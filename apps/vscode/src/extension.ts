import type { ExtensionContext, TextDocument } from 'vscode';

import { commands, tasks, window, workspace } from 'vscode';

import type { ProblemCommand } from './core/bell-command.ts';
import type { ManifestFeatures } from './editor/manifest-features.ts';
import type { ProjectProblems } from './editor/project-problems.ts';
import type { TestExplorer } from './editor/test-explorer.ts';

import {
  bellCommandKinds,
  DISCOVER_TESTS_COMMAND,
  FORMAT_DOCUMENT_COMMAND,
  MUTATE_FILE_COMMAND,
  problemCommands,
  PROJECT_TASK_TYPE,
} from './core/bell-command.ts';
import { isManifestDocument } from './editor/manifest-document.ts';

export const activate = (context: ExtensionContext): void =>
{
  let loading: Promise<ManifestFeatures> | null = null;
  let explorer: TestExplorer | undefined;
  const problems = new Map<ProblemCommand['collection'], ProjectProblems>();
  let isFailureReported = false;

  const startFeatures = async (): Promise<ManifestFeatures> =>
  {
    // The features bring the schemas of the contract, most of the bundle, which no other JSON file needs.
    const { startManifestFeatures } = await import('./editor/manifest-features.ts');
    const features = startManifestFeatures(context.globalState);

    context.subscriptions.push(features);

    return features;
  };

  // A failed load leaves nothing behind, so the next call tries again.
  const loadFeatures = async (): Promise<ManifestFeatures> =>
  {
    loading ??= startFeatures();

    try
    {
      return await loading;
    }
    catch (error)
    {
      loading = null;
      throw error;
    }
  };

  const loadForDocument = async (document: TextDocument): Promise<void> =>
  {
    if (!isManifestDocument(document))
    {
      return;
    }

    try
    {
      await loadFeatures();
    }
    catch (error)
    {
      if (!isFailureReported)
      {
        isFailureReported = true;
        void window.showErrorMessage(`The extension rattlebell did not start: ${String(error)}`);
      }
    }
  };

  for (const kind of bellCommandKinds)
  {
    context.subscriptions.push(commands.registerCommand(`rattlebell.${kind}`, async () =>
    {
      // VS Code shows the user why a command failed, a failed load among it.
      const features = await loadFeatures();

      await features.runCommand(kind);
    }));
  }

  context.subscriptions.push(commands.registerCommand(FORMAT_DOCUMENT_COMMAND, async () =>
  {
    if (!workspace.isTrusted)
    {
      void window.showErrorMessage('rattlebell runs bell fmt only in a trusted workspace.');

      return;
    }

    // Keep the command on the file the user chose, even on the first load.
    const editor = window.activeTextEditor;
    const version = editor?.document.version;
    const { formatDocument } = await import('./editor/format-document.ts');

    if (editor === window.activeTextEditor && version === editor?.document.version)
    {
      await formatDocument();
    }
  }));

  const registerProblems = (
    { id, collection, command }: { id: string; } & Pick<ProblemCommand, 'collection' | 'command'>,
    takesOpenFile: boolean,
  ): void =>
  {
    context.subscriptions.push(commands.registerCommand(id, async () =>
    {
      if (!workspace.isTrusted)
      {
        void window.showErrorMessage(`rattlebell runs bell ${command} only in a trusted workspace.`);

        return;
      }

      // Read before anything loads, so a change of the editor meanwhile chooses no other file.
      const document = window.activeTextEditor?.document;
      const { startProjectProblems } = await import('./editor/project-problems.ts');
      const { findOpenSource } = await import('./editor/open-source.ts');
      const source = takesOpenFile ? findOpenSource(document) : null;

      if (takesOpenFile && source === null)
      {
        return;
      }

      let view = problems.get(collection);

      if (view === undefined)
      {
        view = startProjectProblems(collection);
        problems.set(collection, view);
        context.subscriptions.push(view);
      }

      await view.refresh(command, source);
    }));
  };

  problemCommands.forEach((entry) => registerProblems(entry, false));
  registerProblems({ id: MUTATE_FILE_COMMAND, collection: 'mutation', command: 'mutate' }, true);

  // Listing tests builds them. Only an explicit command enables the controller for this window.
  context.subscriptions.push(commands.registerCommand(DISCOVER_TESTS_COMMAND, async () =>
  {
    if (!workspace.isTrusted)
    {
      void window.showErrorMessage('rattlebell discovers tests only in a trusted workspace.');

      return;
    }

    const { startTestExplorer } = await import('./editor/test-explorer.ts');

    if (explorer === undefined)
    {
      explorer = startTestExplorer();
      context.subscriptions.push(explorer);
    }

    await explorer.discover();
  }));
  context.subscriptions.push(tasks.registerTaskProvider(PROJECT_TASK_TYPE, {
    provideTasks: async (token) =>
    {
      const { listProjectTasks } = await import('./editor/project-tasks.ts');

      return listProjectTasks(token);
    },
    resolveTask: async (task, token) =>
    {
      const { resolveProjectTask } = await import('./editor/project-tasks.ts');

      return resolveProjectTask(task, token);
    },
  }));
  context.subscriptions.push(workspace.onDidOpenTextDocument((document) => void loadForDocument(document)));
  workspace.textDocuments.forEach((document) => void loadForDocument(document));
};
