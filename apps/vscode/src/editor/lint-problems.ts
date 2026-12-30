import type { CancellationToken, Disposable, WorkspaceFolder } from 'vscode';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import {
  commands,
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Position,
  ProgressLocation,
  Range,
  Uri,
  window,
  workspace,
} from 'vscode';

import type { ProjectLint } from '../core/project-lint.ts';

import { describeLint } from '../core/project-lint.ts';
import { callBellLint } from './lint-process.ts';
import { isProjectFolder } from './manifest-document.ts';
import { readProjectProgram } from './settings.ts';

export type LintProblems = Disposable & { refresh: () => Promise<void>; };

type Report = {
  files: Map<string, { uri: Uri; diagnostics: Diagnostic[]; }>;
  notes: string[];
};

const addLint = (report: Report, folder: WorkspaceFolder, lint: ProjectLint): void =>
{
  const { code, isError, message, place } = lint;

  if (place === null)
  {
    report.notes.push(`${toOneLine(folder.name)} • ${code}: ${message}`);

    return;
  }

  const uri = Uri.joinPath(folder.uri, place.path);
  const position = new Position(place.line - 1, place.column - 1);
  const diagnostic = new Diagnostic(
    new Range(position, position),
    message,
    isError ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
  );
  const file = report.files.get(uri.toString()) ?? { uri: uri, diagnostics: [] };

  diagnostic.source = 'bell lint';
  diagnostic.code = code;
  file.diagnostics.push(diagnostic);
  report.files.set(uri.toString(), file);
};

const readProjects = async (token: CancellationToken, signal: AbortSignal): Promise<Report> =>
{
  const report: Report = { files: new Map(), notes: [] };
  const program = readProjectProgram();
  let found = false;

  for (const folder of workspace.workspaceFolders ?? [])
  {
    if (signal.aborted || !await isProjectFolder(folder, token))
    {
      continue;
    }

    found = true;

    try
    {
      const result = await callBellLint({ ...program, folderPath: folder.uri.fsPath, signal: signal });

      for (const lint of result.lints)
      {
        addLint(report, folder, describeLint(lint));
      }
    }
    catch (error)
    {
      // A project that cannot compile must not hide findings from another folder.
      const text = error instanceof Error ? error.message : String(error);

      report.notes.push(`${toOneLine(folder.name)} • ${removeUnseenCharacters(text)}`);
    }
  }

  if (!found && !signal.aborted)
  {
    report.notes.push('Open a local folder with a rattlebell.json at its root to lint a project.');
  }

  return report;
};

export const startLintProblems = (): LintProblems =>
{
  const collection = languages.createDiagnosticCollection('rattlebell.lint');
  const output = window.createOutputChannel('bell lint');
  let active: AbortController | undefined;
  const edited = new Set<string>();

  const foldersChanged = workspace.onDidChangeWorkspaceFolders(() =>
  {
    active?.abort();
    collection.clear();
    output.clear();
  });

  // Results describe the saved sources. Editing a file clears its old findings without starting another program.
  const textChanged = workspace.onDidChangeTextDocument(({ document, contentChanges }) =>
  {
    if (contentChanges.length > 0)
    {
      collection.delete(document.uri);

      if (active !== undefined)
      {
        edited.add(document.uri.toString());
      }
    }
  });

  const refresh = async (token: CancellationToken): Promise<void> =>
  {
    if (token.isCancellationRequested || !workspace.isTrusted)
    {
      return;
    }

    if (active !== undefined)
    {
      void window.showWarningMessage('bell lint is already running. Wait for it to finish or cancel it first.');

      return;
    }

    const abort = new AbortController();
    const listener = token.onCancellationRequested(() => abort.abort());

    active = abort;

    try
    {
      const report = await readProjects(token, abort.signal);

      if (abort.signal.aborted)
      {
        return;
      }

      collection.clear();
      output.clear();

      for (const document of workspace.textDocuments)
      {
        if (document.isDirty)
        {
          edited.add(document.uri.toString());
        }
      }

      for (const [key, { uri, diagnostics }] of report.files)
      {
        if (edited.has(key))
        {
          report.notes.push(`Save ${toOneLine(uri.fsPath)} and run bell lint again to see current findings.`);
        }
        else
        {
          collection.set(uri, diagnostics);
        }
      }

      if (report.notes.length > 0)
      {
        report.notes.forEach((note) => output.appendLine(note));
        output.show(true);
      }
      else if (report.files.size > 0)
      {
        await commands.executeCommand('workbench.actions.view.problems');
      }
      else
      {
        void window.showInformationMessage('bell lint found no lints in the open projects.');
      }
    }
    finally
    {
      active = undefined;
      edited.clear();
      listener.dispose();
    }
  };

  return {
    refresh: async () =>
    {
      await window.withProgress({
        location: ProgressLocation.Notification,
        title: 'Reading project lints with bell',
        cancellable: true,
      }, (_, token) => refresh(token));
    },
    dispose: () =>
    {
      active?.abort();
      foldersChanged.dispose();
      textChanged.dispose();
      output.dispose();
      collection.dispose();
    },
  };
};
