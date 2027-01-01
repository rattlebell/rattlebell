import type { CodeAction, CompletionItem, CompletionList, Hover, TextDocument } from 'vscode';

import { readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

import {
  commands,
  extensions,
  languages,
  Position,
  ProcessExecution,
  Range,
  Selection,
  tasks,
  Uri,
  window,
  workspace,
  WorkspaceEdit,
} from 'vscode';

const WAIT_MS = 15_000;
const POLL_MS = 100;
// Long enough for a program or a load that must not start.
const NO_START_WAIT_MS = 3000;

type SuiteMark = {
  message: string;
  severity: number;
  tags: number[];
  // The text it stands under.
  text: string;
};

type SuiteCompletion = {
  label: string;
  insertedText: string;
  replacedText: string;
  detail: string | null;
};

type SuiteProblem = {
  file: string;
  severity: number;
  code: string;
  message: string;
  line: number;
  column: number;
};

const listProblems = (source: string): SuiteProblem[] =>
{
  return languages.getDiagnostics().flatMap(([uri, diagnostics]) =>
  {
    return diagnostics.filter((diagnostic) => diagnostic.source === source).map((diagnostic) =>
    {
      return {
        file: uri.fsPath,
        severity: diagnostic.severity,
        code: typeof diagnostic.code === 'string' ? diagnostic.code : '',
        message: diagnostic.message,
        line: diagnostic.range.start.line,
        column: diagnostic.range.start.character,
      };
    });
  }).toSorted((left, right) => left.code.localeCompare(right.code));
};

export type SuiteReport = {
  isTrusted: boolean;
  // At another open JSON file. VS Code raises onLanguage:json at its own start too, so no field says inactive.
  isActiveAtOtherFile: boolean;
  isLoadedAtOtherFile: boolean;
  isLoadedAtManifest: boolean;
  projectTasks: { folder: number; name: string; group: string | null; }[];
  defaultBuildFolders: number[];
  macBuildArgs: string[];
  macCheckArgs: string[];
  testExitCodes: (number | null)[];
  formattedText: string;
  afterUndo: string;
  checkProblems: SuiteProblem[];
  proveProblems: SuiteProblem[];
  checkAfterProve: SuiteProblem[];
  lintsAfterProof: SuiteProblem[];
  coverageProblems: SuiteProblem[];
  coverageAfterProof: SuiteProblem[];
  coverageAfterEdit: SuiteProblem[];
  strengthProblems: SuiteProblem[];
  strengthAfterProof: SuiteProblem[];
  strengthAfterEdit: SuiteProblem[];
  mutationProblems: SuiteProblem[];
  mutationAfterProof: SuiteProblem[];
  mutationAfterEdit: SuiteProblem[];
  mutationAfterFile: SuiteProblem[];
  mutationAfterRejection: SuiteProblem[];
  lintProblems: SuiteProblem[];
  afterLintEdit: SuiteProblem[];
  afterLintError: SuiteProblem[];
  afterLintRefresh: SuiteProblem[];
  marks: SuiteMark[];
  hoverTexts: string[];
  nameCompletions: SuiteCompletion[];
  rangeCompletions: SuiteCompletion[];
  quickFixTitles: string[];
  fixedText: string;
  // One for each program that ended.
  installExitCodes: (number | null)[];
  graphExitCodes: (number | null)[];
  // Of the same command in two folders of the workspace, the second started while the first runs.
  pairedExitCodes: (number | null)[];
  // What broke a step, whose field then keeps its empty value.
  failures: string[];
};

const getRequiredVariable = (name: string): string =>
{
  const value = process.env[name];

  if (value === undefined)
  {
    throw new Error(`The start spec sets no ${name}.`);
  }

  return value;
};

// The last answer of read once isReady takes it, or once WAIT_MS passed.
const waitFor = async <TValue>(read: () => TValue, isReady: (value: TValue) => boolean): Promise<TValue> =>
{
  const deadline = Date.now() + WAIT_MS;

  while (!isReady(read()) && Date.now() < deadline)
  {
    await setTimeout(POLL_MS);
  }

  return read();
};

// The features create the output channel rattlebell, for which VS Code writes a file such as 1-rattlebell.log.
const hasLoadedFeatures = (): boolean =>
{
  return readdirSync(getRequiredVariable('RATTLEBELL_LOGS_PATH'), { encoding: 'utf8', recursive: true })
    .some((path) => path.endsWith('-rattlebell.log'));
};

const findPosition = (document: TextDocument, text: string): Position =>
{
  const offset = document.getText().indexOf(text);

  if (offset === -1)
  {
    throw new Error(`The document holds no ${text}.`);
  }

  return document.positionAt(offset + text.length);
};

const listMarks = (document: TextDocument): SuiteMark[] =>
{
  return languages.getDiagnostics(document.uri)
    .filter((diagnostic) => diagnostic.source === 'rattlebell')
    .map((diagnostic) =>
    {
      return {
        message: diagnostic.message,
        severity: diagnostic.severity,
        tags: [...diagnostic.tags ?? []],
        text: document.getText(diagnostic.range),
      };
    });
};

// Those of the extension alone, whose sort text is a place of six digits.
const loadCompletions = async (document: TextDocument, position: Position): Promise<SuiteCompletion[]> =>
{
  const list = await commands.executeCommand<CompletionList>(
    'vscode.executeCompletionItemProvider',
    document.uri,
    position,
  );

  return list.items.filter((item) => /^\d{6}$/u.test(item.sortText ?? '')).map((item: CompletionItem) =>
  {
    const range = item.range instanceof Range ? item.range : item.range?.replacing;
    const inserted = item.insertText ?? '';

    return {
      label: typeof item.label === 'string' ? item.label : item.label.label,
      insertedText: typeof inserted === 'string' ? inserted : inserted.value,
      replacedText: range === undefined ? '' : document.getText(range),
      detail: item.detail ?? null,
    };
  });
};

const replaceText = async (document: TextDocument, range: Range, text: string): Promise<void> =>
{
  const edit = new WorkspaceEdit();

  edit.replace(document.uri, range, text);
  await workspace.applyEdit(edit);
};

const completeTypedName = async (document: TextDocument): Promise<SuiteCompletion[]> =>
{
  const listStart = findPosition(document, '"dependencies": {');

  await replaceText(document, new Range(listStart, listStart), '"acme__js"');

  const typedEnd = listStart.translate(0, '"acme__js"'.length);
  const completions = await loadCompletions(document, typedEnd.translate(0, -1));

  await replaceText(document, new Range(listStart, typedEnd), '');

  return completions;
};

// The exit code of each program that ended once start ran.
const collectExitCodes = async (params: {
  start: () => Promise<void>;
  // 0 where no program may start.
  expectedCount: number;
}): Promise<(number | null)[]> =>
{
  const exitCodes: (number | null)[] = [];
  const listener = tasks.onDidEndTaskProcess((event) =>
  {
    exitCodes.push(event.exitCode ?? null);
  });

  await params.start();

  if (params.expectedCount === 0)
  {
    await setTimeout(NO_START_WAIT_MS);
  }
  else
  {
    await waitFor(() => exitCodes.length, (count) => count >= params.expectedCount);
  }

  listener.dispose();

  return exitCodes;
};

const installInFolder = async (folder: Uri): Promise<void> =>
{
  await window.showTextDocument(await workspace.openTextDocument(Uri.joinPath(folder, 'rattlebell.json')));
  await commands.executeCommand('rattlebell.install');
};

const fillReport = async (report: SuiteReport): Promise<void> =>
{
  const attempt = async (step: string, runStep: () => Promise<void>): Promise<void> =>
  {
    try
    {
      await runStep();
    }
    catch (error)
    {
      report.failures.push(`${step}: ${String(error)}`);
    }
  };

  const extension = extensions.getExtension(getRequiredVariable('RATTLEBELL_EXTENSION_ID'));
  const folder = workspace.workspaceFolders?.[0];

  if (extension === undefined || folder === undefined)
  {
    throw new Error('VS Code holds no extension or no folder.');
  }

  report.isTrusted = workspace.isTrusted;

  await attempt('project tasks', async () =>
  {
    // VS Code asks for trust before it consults a provider, a dialog it cannot show in a test.
    if (!workspace.isTrusted)
    {
      return;
    }

    const projectTasks = await tasks.fetchTasks({ type: 'rattlebell-project' });

    report.projectTasks = projectTasks.map((task) => ({
      folder: typeof task.scope === 'object' ? task.scope.index : -1,
      name: task.name,
      group: task.group?.id ?? null,
    })).toSorted((left, right) => left.folder - right.folder || left.name.localeCompare(right.name));
    report.defaultBuildFolders = projectTasks.flatMap((task) =>
    {
      return typeof task.scope === 'object' && task.group?.id === 'build' && task.group.isDefault
        ? [task.scope.index]
        : [];
    });

    const native = projectTasks.find((task) => task.name === 'Mac release')?.execution;
    report.macBuildArgs = native instanceof ProcessExecution ? native.args : [];
    const checked = projectTasks.find((task) => task.name === 'Mac source check')?.execution;
    report.macCheckArgs = checked instanceof ProcessExecution ? checked.args : [];

    const test = projectTasks.find((task) =>
    {
      return typeof task.scope === 'object' && task.scope.index === 1 && task.group?.id === 'test'
        && task.definition['bin'] === 'serve';
    });

    if (test !== undefined)
    {
      report.testExitCodes = await collectExitCodes({
        start: async () =>
        {
          await tasks.executeTask(test);
        },
        expectedCount: 1,
      });
    }
  });
  await workspace.openTextDocument(Uri.joinPath(folder.uri, '.vscode/settings.json'));
  report.isActiveAtOtherFile = await waitFor(() => extension.isActive, (active) => active);
  await attempt('discover tests', async () =>
  {
    await commands.executeCommand('rattlebell.discoverTests');
  });
  await attempt('project lints', async () =>
  {
    await commands.executeCommand('rattlebell.lintProjects');
    report.lintProblems = listProblems('bell lint');
  });

  await attempt('contract coverage', async () =>
  {
    await commands.executeCommand('rattlebell.contractCoverage');
    report.coverageProblems = listProblems('bell docs --contract-coverage');
  });

  await attempt('contract strength', async () =>
  {
    await commands.executeCommand('rattlebell.strengthProjects');
    report.strengthProblems = listProblems('bell strength');
  });

  await attempt('mutation run', async () =>
  {
    await commands.executeCommand('rattlebell.mutateProjects');
    report.mutationProblems = listProblems('bell mutate');
  });

  await attempt('format an unsaved file', async () =>
  {
    // The trusted workspace has several projects. The untrusted run opens the first folder alone.
    const formatFolder = workspace.workspaceFolders?.[1] ?? folder;
    const source = await workspace.openTextDocument(Uri.joinPath(formatFolder.uri, 'format me.rt'));
    await window.showTextDocument(source);
    await replaceText(
      source,
      new Range(source.positionAt(0), source.positionAt(source.getText().length)),
      'fn draft( ){}\n',
    );
    await commands.executeCommand('rattlebell.formatDocument');
    report.formattedText = source.getText();

    if (workspace.isTrusted)
    {
      await commands.executeCommand('undo');
      report.afterUndo = source.getText();
    }

    await commands.executeCommand('workbench.action.files.revert');
  });

  await attempt('project proofs', async () =>
  {
    await commands.executeCommand('rattlebell.checkProjects');
    report.checkProblems = listProblems('bell check');
    await commands.executeCommand('rattlebell.proveProjects');
    report.proveProblems = listProblems('bell prove');
    report.checkAfterProve = listProblems('bell check');
    report.lintsAfterProof = listProblems('bell lint');
    report.coverageAfterProof = listProblems('bell docs --contract-coverage');
    report.strengthAfterProof = listProblems('bell strength');
    report.mutationAfterProof = listProblems('bell mutate');
  });

  await attempt('refresh lints', async () =>
  {
    if (workspace.isTrusted)
    {
      const source = await workspace.openTextDocument(Uri.joinPath(folder.uri, 'crates/codec/src/lib.rt'));
      const edit = new WorkspaceEdit();

      edit.insert(source.uri, new Position(0, 0), '\n');
      await workspace.applyEdit(edit);
      report.afterLintEdit = listProblems('bell lint');
      report.coverageAfterEdit = listProblems('bell docs --contract-coverage');
      report.strengthAfterEdit = listProblems('bell strength');
      report.mutationAfterEdit = listProblems('bell mutate');
      await window.showTextDocument(source);
      // The unsaved file starts no run.
      await commands.executeCommand('rattlebell.mutateFile');
      await source.save();
      await commands.executeCommand('rattlebell.mutateFile');
      report.mutationAfterFile = listProblems('bell mutate');
      const other = await workspace.openTextDocument(Uri.joinPath(folder.uri, 'crates/codec/src/other.rt'));
      await window.showTextDocument(other);
      await commands.executeCommand('rattlebell.mutateFile');
      report.mutationAfterRejection = listProblems('bell mutate');
      await commands.executeCommand('rattlebell.lintProjects');
      report.afterLintError = listProblems('bell lint');
      await commands.executeCommand('rattlebell.lintProjects');
      report.afterLintRefresh = listProblems('bell lint');
    }
  });
  // Discovery and Problems also leave the manifest features asleep. VS Code publishes new test items in batches.
  await setTimeout(NO_START_WAIT_MS);
  report.isLoadedAtOtherFile = hasLoadedFeatures();

  await attempt('Test Explorer', async () =>
  {
    if (workspace.isTrusted)
    {
      await commands.executeCommand('testing.runAll');
      await commands.executeCommand('testing.reRunFailTests');
    }
  });

  const document = await workspace.openTextDocument(Uri.joinPath(folder.uri, 'rattlebell.json'));

  await window.showTextDocument(document);
  report.isLoadedAtManifest = await waitFor(hasLoadedFeatures, (loaded) => loaded);

  await attempt('marks', async () =>
  {
    report.marks = await waitFor(() => listMarks(document), (marks) => marks.length > 0);
  });
  await attempt('hover', async () =>
  {
    const hovers = await commands.executeCommand<Hover[]>(
      'vscode.executeHoverProvider',
      document.uri,
      findPosition(document, '"acme__ht'),
    );

    report.hoverTexts = hovers.flatMap((hover) => hover.contents).map((content) =>
    {
      return typeof content === 'string' ? content : content.value;
    });
  });
  await attempt('completion of a name', async () =>
  {
    report.nameCompletions = await completeTypedName(document);
  });
  await attempt('completion of a range', async () =>
  {
    report.rangeCompletions = await loadCompletions(document, findPosition(document, '"acme__http": "'));
  });
  await attempt('quick fix', async () =>
  {
    const position = findPosition(document, '"acme__http": "^');
    const actions = await commands.executeCommand<CodeAction[]>(
      'vscode.executeCodeActionProvider',
      document.uri,
      new Range(position, position),
    );
    const fixes = actions.filter((action) => action.title.startsWith('Use '));

    report.quickFixTitles = fixes.map((action) => action.title);

    const edit = fixes[0]?.edit;

    if (edit !== undefined)
    {
      await workspace.applyEdit(edit);
    }

    report.fixedText = document.getText();
  });
  await attempt('install', async () =>
  {
    report.installExitCodes = await collectExitCodes({
      start: () => installInFolder(folder.uri),
      expectedCount: workspace.isTrusted ? 1 : 0,
    });
  });
  await attempt('show the tree and follow a path dependency in both directions at its value', async () =>
  {
    report.graphExitCodes = await collectExitCodes({
      start: async () =>
      {
        const editor = await window.showTextDocument(document);
        const position = findPosition(document, '"acme__local": { "path": "../lo');

        editor.selection = new Selection(position, position);
        await commands.executeCommand('rattlebell.why');
        await commands.executeCommand('rattlebell.dependents');
        await commands.executeCommand('rattlebell.tree');
      },
      expectedCount: workspace.isTrusted ? 3 : 0,
    });
  });
  await attempt('install in two folders at once', async () =>
  {
    report.pairedExitCodes = await collectExitCodes({
      start: async () =>
      {
        await installInFolder(Uri.joinPath(folder.uri, 'paired/first'));
        await installInFolder(Uri.joinPath(folder.uri, 'paired/second'));
      },
      expectedCount: workspace.isTrusted ? 2 : 0,
    });
  });
};

// VS Code calls it by this name.
export const run = async (): Promise<void> =>
{
  const report: SuiteReport = {
    isTrusted: false,
    isActiveAtOtherFile: false,
    isLoadedAtOtherFile: false,
    isLoadedAtManifest: false,
    projectTasks: [],
    defaultBuildFolders: [],
    macBuildArgs: [],
    macCheckArgs: [],
    testExitCodes: [],
    formattedText: '',
    afterUndo: '',
    checkProblems: [],
    proveProblems: [],
    checkAfterProve: [],
    lintsAfterProof: [],
    coverageProblems: [],
    coverageAfterProof: [],
    coverageAfterEdit: [],
    strengthProblems: [],
    strengthAfterProof: [],
    strengthAfterEdit: [],
    mutationProblems: [],
    mutationAfterProof: [],
    mutationAfterEdit: [],
    mutationAfterFile: [],
    mutationAfterRejection: [],
    lintProblems: [],
    afterLintEdit: [],
    afterLintError: [],
    afterLintRefresh: [],
    marks: [],
    hoverTexts: [],
    nameCompletions: [],
    rangeCompletions: [],
    quickFixTitles: [],
    fixedText: '',
    installExitCodes: [],
    graphExitCodes: [],
    pairedExitCodes: [],
    failures: [],
  };

  try
  {
    await fillReport(report);
  }
  catch (error)
  {
    report.failures.push(String(error));
  }

  await writeFile(getRequiredVariable('RATTLEBELL_SUITE_REPORT'), JSON.stringify(report));
};
