import type { CancellationToken, Disposable, Uri, WorkspaceFolder } from 'vscode';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { commands, Diagnostic, DiagnosticSeverity, languages, ProgressLocation, window, workspace } from 'vscode';

import type { ProblemCommand } from '../core/bell-command.ts';
import type { ProjectProblem } from '../core/project-problem.ts';
import type { OpenSource } from './open-source.ts';
import type { ReadSourceLocation } from './source-location.ts';

import { describeCoverage } from '../core/project-coverage.ts';
import { describeLint } from '../core/project-lint.ts';
import { describeMutation } from '../core/project-mutation.ts';
import { describeProof } from '../core/project-proof.ts';
import { describeStrength } from '../core/project-strength.ts';
import { settingNames } from '../core/setting-names.ts';
import { callBellCoverage } from './coverage-process.ts';
import { callBellLint } from './lint-process.ts';
import { isProjectFolder } from './manifest-document.ts';
import { callBellMutate } from './mutate-process.ts';
import { ProjectSourceError } from './project-process.ts';
import { callBellProof } from './proof-process.ts';
import { readExtensionSettings, readProjectProgram } from './settings.ts';
import { createSourceLocationReader } from './source-location.ts';
import { checkBellSources } from './source-process.ts';
import { callBellStrength } from './strength-process.ts';

type Command = ProblemCommand['command'];

export type ProjectProblems = Disposable & {
  // With a source, only its folder runs and only its findings are replaced. bell mutate alone takes one.
  refresh: (command: Command, source: OpenSource | null) => Promise<void>;
};

const done: Record<Command, string> = {
  'build --check': 'bell build --check accepted the saved sources. Run bell check to verify contracts.',
  'docs --contract-coverage':
    'Every public function in the saved projects has contract clauses. Run bell check to verify the code.',
  lint: 'bell lint found no lints in the saved sources.',
  strength: 'bell strength found no unmarked loose contracts or open questions. Run bell check to verify the code.',
  mutate: 'bell mutate found no change the proof accepts. Every change it could compile was caught.',
  check: 'bell check accepted every package in the saved projects.',
  prove: 'bell prove found no open goals in the saved sources. Run bell check for a verdict.',
};

type Report = {
  files: Map<string, { uri: Uri; diagnostics: Diagnostic[]; }>;
  notes: string[];
};

const addProblem = async (
  report: Report,
  folder: WorkspaceFolder,
  command: Command,
  problem: ProjectProblem,
  readLocation: ReadSourceLocation,
): Promise<void> =>
{
  const { code, isError, message, place } = problem;

  if (place === null)
  {
    report.notes.push(`${toOneLine(folder.name)} • ${code}: ${message}`);

    return;
  }

  const { uri, range } = await readLocation(place);
  const diagnostic = new Diagnostic(
    range,
    message,
    isError ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
  );
  const file = report.files.get(uri.toString()) ?? { uri: uri, diagnostics: [] };

  diagnostic.source = `bell ${command}`;
  diagnostic.code = code;
  file.diagnostics.push(diagnostic);
  report.files.set(uri.toString(), file);
};

const readProjects = async (
  command: Command,
  source: OpenSource | null,
  token: CancellationToken,
  signal: AbortSignal,
): Promise<Report> =>
{
  const report: Report = { files: new Map(), notes: [] };
  const settings = readExtensionSettings();
  const program = readProjectProgram(settings);
  let found = false;

  for (const folder of source === null ? workspace.workspaceFolders ?? [] : [source.folder])
  {
    if (signal.aborted || !await isProjectFolder(folder, token))
    {
      continue;
    }

    found = true;

    let problems: ProjectProblem[];

    try
    {
      const call = { ...program, folderPath: folder.uri.fsPath, signal: signal };

      switch (command)
      {
        case 'build --check':
          await checkBellSources({
            ...call,
            sourceCheckTarget: settings.sourceCheckTarget,
            macCompilerPath: settings.macCompilerPath,
          });
          problems = [];
          break;
        case 'docs --contract-coverage':
          problems = describeCoverage(await callBellCoverage(call));
          break;
        case 'lint':
          problems = (await callBellLint(call)).lints.map(describeLint);
          break;
        case 'strength':
          problems = describeStrength(await callBellStrength(call));
          break;
        case 'mutate':
          problems = describeMutation(await callBellMutate({ ...call, filePath: source?.path ?? null }));
          break;
        case 'check':
        case 'prove':
          problems = describeProof(await callBellProof(call, command));
          break;
      }
    }
    catch (error)
    {
      // A project that cannot compile must not hide findings from another folder.
      const text = error instanceof Error ? error.message : String(error);

      report.notes.push(`${toOneLine(folder.name)} • ${removeUnseenCharacters(text)}`);
      problems = error instanceof ProjectSourceError ? error.findings : [];
    }

    const readLocation = createSourceLocationReader(folder);

    for (const problem of problems)
    {
      if (signal.aborted)
      {
        break;
      }

      // Compiling one file can also reject a sibling. Keep its earlier diagnostics and show the error in Output.
      if (source !== null && problem.place !== null && problem.place.path !== source.path)
      {
        report.notes.push(`${toOneLine(problem.place.path)}:${problem.place.line} • ${problem.message}`);

        continue;
      }

      await addProblem(report, folder, command, problem, readLocation);
    }
  }

  if (!found && !signal.aborted)
  {
    report.notes.push(`Open a local folder with a rattlebell.json at its root to run bell ${command}.`);
  }

  return report;
};

export const startProjectProblems = (kind: ProblemCommand['collection']): ProjectProblems =>
{
  const collection = languages.createDiagnosticCollection(`rattlebell.${kind}`);
  const outputNames: Record<ProblemCommand['collection'], string> = {
    proof: 'bell proofs',
    lint: 'bell lint',
    strength: 'bell strength',
    mutation: 'bell mutate',
    coverage: 'bell docs --contract-coverage',
    sources: 'bell build --check',
  };
  const output = window.createOutputChannel(outputNames[kind]);
  let active: AbortController | undefined;
  const edited = new Set<string>();

  const clear = (): void =>
  {
    active?.abort();
    collection.clear();
    output.clear();
  };
  const foldersChanged = workspace.onDidChangeWorkspaceFolders(clear);
  const compilerChanged = kind === 'sources'
    ? workspace.onDidChangeConfiguration((event) =>
    {
      if (
        event.affectsConfiguration(settingNames.sourceCheckTarget)
        || event.affectsConfiguration(settingNames.macCompilerPath)
      )
      {
        clear();
      }
    })
    : undefined;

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

  const refresh = async (command: Command, source: OpenSource | null, token: CancellationToken): Promise<void> =>
  {
    if (token.isCancellationRequested || !workspace.isTrusted)
    {
      return;
    }

    if (active !== undefined)
    {
      const activity = kind === 'proof' ? 'A proof' : output.name;
      void window.showWarningMessage(`${activity} is already running. Wait for it to finish or cancel it first.`);

      return;
    }

    const abort = new AbortController();
    const listener = token.onCancellationRequested(() => abort.abort());

    active = abort;

    try
    {
      const report = await readProjects(command, source, token, abort.signal);

      if (abort.signal.aborted)
      {
        return;
      }

      if (source === null)
      {
        collection.clear();
      }
      else
      {
        // The findings of a longer run in the other files still stand.
        collection.delete(source.uri);
      }

      output.clear();

      for (const document of workspace.textDocuments)
      {
        if (document.isDirty)
        {
          edited.add(document.uri.toString());
        }
      }

      let hasProblems = false;

      for (const [key, { uri, diagnostics }] of report.files)
      {
        if (edited.has(key))
        {
          report.notes.push(`Save ${toOneLine(uri.fsPath)} and run bell ${command} again to see current findings.`);
        }
        else
        {
          collection.set(uri, diagnostics);
          hasProblems = true;
        }
      }

      report.notes.forEach((note) => output.appendLine(note));

      if (hasProblems)
      {
        await commands.executeCommand('workbench.actions.view.problems');

        if (report.notes.length > 0)
        {
          void window.showInformationMessage(`See ${output.name} in Output for additional results.`);
        }
      }
      else if (report.notes.length > 0)
      {
        output.show(true);
      }
      else
      {
        void window.showInformationMessage(done[command]);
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
    refresh: async (command, source) =>
    {
      await window.withProgress({
        location: ProgressLocation.Notification,
        title: `Running bell ${command} on ${source === null ? 'the open projects' : toOneLine(source.path)}`,
        cancellable: true,
      }, (_, token) => refresh(command, source, token));
    },
    dispose: () =>
    {
      active?.abort();
      foldersChanged.dispose();
      compilerChanged?.dispose();
      textChanged.dispose();
      output.dispose();
      collection.dispose();
    },
  };
};
