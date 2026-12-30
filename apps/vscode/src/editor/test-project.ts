import type { TestFailure, TestListing } from '@rattlebell/contract/test-command';
import type { TestController, TestItem, TestRun, TestRunRequest, WorkspaceFolder } from 'vscode';

import { removeUnseenCharacters, toOneLine } from '@rattlebell/contract/foreign-text';
import { cutToMessageEnd } from '@rattlebell/contract/reported-text';
import { TestMessage } from 'vscode';

import type { CaseAnswer } from '../core/test-answers.ts';
import type { TestGroup, TestProfile } from '../core/test-plan.ts';
import type { ReadSourceLocation } from './source-location.ts';

import { describeTestCase, describeTestFailure, matchTestAnswers } from '../core/test-answers.ts';
import { groupProjectTests, planTestCalls } from '../core/test-plan.ts';
import { isProjectFolder } from './manifest-document.ts';
import { ProjectSourceError } from './project-process.ts';
import { readProjectProgram } from './settings.ts';
import { createSourceLocationReader } from './source-location.ts';
import { callBellTests } from './test-process.ts';

export type TestProject = {
  folder: WorkspaceFolder;
  name: string;
  root: TestItem;
  groups: TestGroup[];
  items: Map<string, TestItem>;
};

export const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

const runBell = (folder: WorkspaceFolder, args: string[], signal: AbortSignal) =>
{
  return callBellTests({
    ...readProjectProgram(),
    folderPath: folder.uri.fsPath,
    args: args,
    signal: signal,
  });
};

const buildTree = (controller: TestController, folder: WorkspaceFolder, listing: TestListing): TestProject =>
{
  const root = controller.createTestItem(folder.uri.toString(), folder.name, folder.uri);
  const items = new Map([[root.id, root]]);
  const groups = groupProjectTests(listing.tests);

  root.description = groups.length === 0 ? 'No tests found' : listing.name;

  for (const group of groups)
  {
    const parent = controller.createTestItem(group.id, group.label);

    root.children.add(parent);
    items.set(group.id, parent);

    for (const entry of group.cases)
    {
      const item = controller.createTestItem(entry.id, toOneLine(entry.name));

      item.description = describeTestCase(entry);
      parent.children.add(item);
      items.set(entry.id, item);
    }
  }

  return { folder: folder, name: listing.name, root: root, groups: groups, items: items };
};

export const discoverProject = async (
  controller: TestController,
  folder: WorkspaceFolder,
  signal: AbortSignal,
): Promise<TestProject> =>
{
  const listing = await runBell(folder, ['--list'], signal);

  if (!listing.listed)
  {
    throw new Error('Expected a list of tests. Check that bell supports bell test --list.');
  }

  return buildTree(controller, folder, listing);
};

const failureMessage = async (
  project: TestProject,
  failure: TestFailure,
  readLocation: ReadSourceLocation,
): Promise<TestMessage> =>
{
  const { message: text, place } = describeTestFailure(project.name, failure);
  const message = new TestMessage(text);

  if (place !== null)
  {
    message.location = await readLocation(place);
  }

  return message;
};

const showAnswer = async (
  project: TestProject,
  run: TestRun,
  answer: CaseAnswer,
  readLocation: ReadSourceLocation,
): Promise<void> =>
{
  const item = project.items.get(answer.id);

  if (item === undefined)
  {
    return;
  }

  for (const text of [...answer.reasons, ...answer.failures.map((failure) => failure.printedText)])
  {
    if (text !== '')
    {
      const output = removeUnseenCharacters(cutToMessageEnd(text)).replace(/\r?\n/gu, '\r\n');

      run.appendOutput(`${output}\r\n`, undefined, item);
    }
  }

  if (answer.failures.length > 0)
  {
    run.failed(
      item,
      await Promise.all(answer.failures.map((failure) => failureMessage(project, failure, readLocation))),
    );
  }
  else if (answer.passed)
  {
    run.passed(item);
  }
  else
  {
    run.skipped(item);
  }
};

// IDs below the folder repeat across projects. VS Code returns the same objects the controller created.
const selectedIds = (project: TestProject, items: readonly TestItem[]): Set<string> =>
{
  return new Set(items.filter((item) => project.items.get(item.id) === item).map((item) => item.id));
};

export const runProjectTests = async (
  project: TestProject,
  request: TestRunRequest,
  run: TestRun,
  signal: AbortSignal,
  profile: TestProfile,
): Promise<void> =>
{
  const calls = planTestCalls({
    projectId: project.root.id,
    groups: project.groups,
    include: request.include === undefined ? undefined : selectedIds(project, request.include),
    exclude: selectedIds(project, request.exclude ?? []),
    profile: profile,
  });

  // One project has one test work folder. Wait for each call to finish before starting the next.
  for (const call of calls)
  {
    if (signal.aborted)
    {
      break;
    }

    const items = call.cases.flatMap((entry) => project.items.get(entry.id) ?? []);

    items.forEach((item) => run.started(item));

    try
    {
      if (!await isProjectFolder(project.folder, run.token))
      {
        throw new Error('The project folder is no longer available. Refresh the tests to update the list.');
      }

      const result = await runBell(project.folder, call.args, signal);

      if (result.listed || result.name !== project.name)
      {
        throw new Error('The project has changed. Refresh the tests and run them again.');
      }

      if (profile === 'release' && !result.release)
      {
        throw new Error('Expected tests in release mode. Check that bell supports bell test --release.');
      }

      const readLocation = createSourceLocationReader(project.folder);

      for (const answer of matchTestAnswers(call.cases, result.tests))
      {
        await showAnswer(project, run, answer, readLocation);
      }
    }
    catch (error)
    {
      const message = new TestMessage(errorText(error));
      const first = error instanceof ProjectSourceError && error.projectName === project.name
        ? error.findings[0]
        : undefined;

      if (first !== undefined && !signal.aborted)
      {
        message.location = await createSourceLocationReader(project.folder)(first.place);
      }

      for (const item of items)
      {
        if (signal.aborted)
        {
          run.skipped(item);
        }
        else
        {
          run.errored(item, message);
        }
      }

      break;
    }
  }
};
