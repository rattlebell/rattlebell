import type { CancellationToken, Disposable, TestItem, TestRunProfile } from 'vscode';

import { commands, ProgressLocation, TestRunProfileKind, tests, window, workspace } from 'vscode';

import type { TestProfile } from '../core/test-plan.ts';
import type { TestProject } from './test-project.ts';

import { isProjectFolder } from './manifest-document.ts';
import { discoverProject, errorText, runProjectTests } from './test-project.ts';

export type TestExplorer = Disposable & { discover: () => Promise<void>; };

export const startTestExplorer = (): TestExplorer =>
{
  const controller = tests.createTestController('rattlebell.tests', 'rattlebell');
  let projects: TestProject[] = [];
  let active: AbortController | undefined;

  const perform = async (tokens: CancellationToken[], work: (signal: AbortSignal) => Promise<void>): Promise<void> =>
  {
    if (!workspace.isTrusted || tokens.some((token) => token.isCancellationRequested))
    {
      return;
    }

    if (active !== undefined)
    {
      void window.showWarningMessage(
        'rattlebell is already listing or running tests. Wait for it to finish or cancel it first.',
      );

      return;
    }

    const abort = new AbortController();
    const listeners = tokens.map((token) => token.onCancellationRequested(() => abort.abort()));

    active = abort;

    try
    {
      await work(abort.signal);
    }
    finally
    {
      for (const listener of listeners)
      {
        listener.dispose();
      }

      active = undefined;
    }
  };

  const refresh = (token: CancellationToken): Promise<void> =>
  {
    return perform([token], async (signal) =>
    {
      const next: TestProject[] = [];
      const items: TestItem[] = [];

      for (const folder of workspace.workspaceFolders ?? [])
      {
        if (signal.aborted || !await isProjectFolder(folder, token))
        {
          continue;
        }

        try
        {
          const project = await discoverProject(controller, folder, signal);

          next.push(project);
          items.push(project.root);
        }
        catch (error)
        {
          // A project that cannot build leaves the other folders available.
          const item = controller.createTestItem(folder.uri.toString(), folder.name, folder.uri);

          item.error = errorText(error);
          items.push(item);
        }
      }

      if (!signal.aborted)
      {
        projects = next;
        controller.items.replace(items);

        if (items.length === 0)
        {
          void window.showInformationMessage(
            'Open a local folder with a rattlebell.json at its root to discover tests.',
          );
        }
      }
    });
  };

  const runHandler = (profile: TestProfile): TestRunProfile['runHandler'] => async (request, token) =>
  {
    const run = controller.createTestRun(request);

    try
    {
      await perform([token, run.token], async (signal) =>
      {
        for (const project of projects)
        {
          if (signal.aborted)
          {
            break;
          }

          await runProjectTests(project, request, run, signal, profile);
        }
      });
    }
    catch (error)
    {
      void window.showErrorMessage(errorText(error));
    }
    finally
    {
      run.end();
    }
  };

  controller.refreshHandler = refresh;
  controller.createRunProfile('Run with bell', TestRunProfileKind.Run, runHandler('default'), true);
  controller.createRunProfile(
    'Run with bell including ignored tests',
    TestRunProfileKind.Run,
    runHandler('include-ignored'),
    false,
  );
  controller.createRunProfile(
    'Run with bell using release optimizations',
    TestRunProfileKind.Run,
    runHandler('release'),
    false,
  );

  const changedFolders = workspace.onDidChangeWorkspaceFolders(() =>
  {
    active?.abort();
    projects = [];
    controller.items.replace([]);
  });

  return {
    discover: async () =>
    {
      await window.withProgress({
        location: ProgressLocation.Notification,
        title: 'Discovering tests with bell',
        cancellable: true,
      }, (_, token) => refresh(token));
      await commands.executeCommand('workbench.view.testing.focus');
    },
    dispose: () =>
    {
      active?.abort();
      changedFolders.dispose();
      controller.dispose();
    },
  };
};
