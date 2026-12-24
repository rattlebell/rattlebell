import { beforeEach, describe, expect, it } from 'vitest';

import type { ChildProcessEnd, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandEvent } from '../command.ts';
import type { SpecBazelProject } from '../testing/bazel.ts';
import type { VerifiedBuildCommandText } from '../toolchain/host.ts';
import type { BazelWorkspace } from './bazel-workspace.ts';

import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { hasSucceeded } from '@rattlebell/child-process/child-process';

import { buildSpecBazelContext, buildSpecBazelEnv, createSpecBazelProject } from '../testing/bazel.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { createSpecProgram } from '../testing/program.ts';
import { specAppLockfile, specAppManifest, specGeometryManifest } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  findBazelFault,
  findLinkedSourcePath,
  openBazelWorkspace,
  runWithDownloadFallback,
} from './bazel-workspace.ts';

const openSpecWorkspace = (params: {
  project: SpecBazelProject;
  commandText: VerifiedBuildCommandText;
  values?: Record<string, string>;
}): Promise<BellResult<BazelWorkspace>> =>
{
  const context = buildSpecBazelContext({
    project: params.project,
    env: buildSpecBazelEnv(params.project, params.values ?? {}),
    report: () =>
    {
      // No spec reads what the opening reports.
    },
  });

  return openBazelWorkspace({
    installed: {
      project: { folderPath: params.project.projectFolderPath, manifest: specAppManifest },
      lockfile: specAppLockfile,
      crateManifests: { [specGeometryManifest.name]: specGeometryManifest },
    },
    commandText: params.commandText,
    timeout: null,
    context: context,
  });
};

describe('openBazelWorkspace', () =>
{
  let project: SpecBazelProject;

  beforeEach(async () =>
  {
    project = await createSpecBazelProject();
  });

  it('writes the workspace of the command into its own folder and names the sources of the root project', async () =>
  {
    await writeFolderFiles(project.projectFolderPath, { 'specs/App.antt': 'spec\n', 'notes.md': 'Notes.\n' });

    const workspace = getSpecValue(await openSpecWorkspace({ project: project, commandText: 'bell prove' }));
    const workspaceFolderPath = join(project.projectFolderPath, '.rattlebell', 'prove', 'workspace');

    expect(workspace.plan.workspaceFolderPath).toBe(workspaceFolderPath);
    expect(workspace.ownSourcePaths).toEqual(['specs/App.antt', 'src/main.rt']);
    expect(await readFile(join(workspaceFolderPath, 'app', 'specs', 'App.antt'), 'utf8')).toBe('spec\n');
    expect(await readFile(join(workspaceFolderPath, 'geometry', 'src', 'lib.rt'), 'utf8')).toBe('pub fn area() {}\n');
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell', 'check'))).toBe(false);
  });

  it('writes the workspace anew in the folder that stands, on which the server of Bazel rests', async () =>
  {
    const workspaceFolderPath = join(project.projectFolderPath, '.rattlebell', 'prove', 'workspace');
    const staleFilePath = join(workspaceFolderPath, 'app', 'src', 'stale.rt');

    await openSpecWorkspace({ project: project, commandText: 'bell prove' });
    await writeFile(staleFilePath, 'fn stale() {}\n');

    const { ino: inodeBefore } = await stat(workspaceFolderPath);

    await openSpecWorkspace({ project: project, commandText: 'bell prove' });

    expect((await stat(workspaceFolderPath)).ino).toBe(inodeBefore);
    expect(await isPathPresent(staleFilePath)).toBe(false);
  });

  it('starts no Bazel', async () =>
  {
    const outcome = await openSpecWorkspace({ project: project, commandText: 'bell prove', values: { PATH: '' } });

    expect(outcome.success).toBe(true);
  });
});

describe('findBazelFault', () =>
{
  it('names the command of the workspace in the fix of a wrong version', async () =>
  {
    const project = await createSpecBazelProject();
    const workspace = getSpecValue(
      await openSpecWorkspace({
        project: project,
        commandText: 'bell prove',
        values: { SPEC_BAZEL_VERSION: '8.4.2' },
      }),
    );

    const fault = await findBazelFault(workspace, null);

    expect(fault?.code).toBe('bazel-version-mismatch');
    expect(fault?.fix).toContain('`bell prove` again');
  });

  it('says that a probe an interrupt ended was stopped, and nothing of a wrong version', async () =>
  {
    const project = await createSpecBazelProject();
    const workspace = getSpecValue(
      await openSpecWorkspace({
        project: project,
        commandText: 'bell prove',
        values: { PATH: await createSpecProgram('bazel', 'kill -INT $$\n') },
      }),
    );

    expect(await findBazelFault(workspace, null)).toEqual({
      code: 'build-failed',
      message: '`bazel --version` was stopped before it answered: it was killed by the signal SIGINT.',
      fix: 'Run `bell prove` again, and let it run to its end.',
    });
  });
});

describe('findLinkedSourcePath', () =>
{
  let packageFolderPath: string;

  beforeEach(async () =>
  {
    packageFolderPath = await createTemporaryFolder();
  });

  it('answers null for a regular file and for a missing one', async () =>
  {
    await writeFolderFiles(packageFolderPath, { 'proofs/Lib.antt': 'proofs\n' });

    expect(await findLinkedSourcePath(packageFolderPath, 'proofs/Lib.antt')).toEqual({ success: true, value: null });
    expect(await findLinkedSourcePath(packageFolderPath, 'specs/Lib.antt')).toEqual({ success: true, value: null });
  });

  it.each([
    { title: 'a linked file', linkPath: 'proofs/Lib.antt' },
    { title: 'a linked folder above it', linkPath: 'proofs' },
  ])('answers $title, also one that leads nowhere', async (testCase) =>
  {
    const linkPath = join(packageFolderPath, testCase.linkPath);

    await mkdir(dirname(linkPath), { recursive: true });
    await symlink('/nowhere/proofs', linkPath);

    expect(await findLinkedSourcePath(packageFolderPath, 'proofs/Lib.antt')).toEqual({
      success: true,
      value: testCase.linkPath,
    });
  });
});

type SpecRun = {
  command: string[];
  timeout: ChildProcessTimeout | null;
};

const SPEC_TAMPERED_FILE_NAME = 'tampered';

const specFailedEnd: ChildProcessEnd = { kind: 'exited', exitCode: 1 };

describe('runWithDownloadFallback', () =>
{
  let workspace: BazelWorkspace;
  let runs: SpecRun[];
  let events: CommandEvent[];

  beforeEach(async () =>
  {
    const project = await createSpecBazelProject();

    workspace = getSpecValue(await openSpecWorkspace({ project: project, commandText: 'bell check' }));
    runs = [];
    events = [];
  });

  const recordEvent = (event: CommandEvent): void =>
  {
    events.push(event);
  };

  // Each run ends with the next of the ends and leaves a file in the workspace; an end other than 0 leaves something
  // open.
  const runSpecFallback = (params: {
    ends: ChildProcessEnd[];
    workspace?: BazelWorkspace;
    timeout?: ChildProcessTimeout;
    times?: number[];
  }): ReturnType<typeof runWithDownloadFallback<ChildProcessEnd>> =>
  {
    const ends = [...params.ends];
    const times = [...(params.times ?? [0, 0])];

    const readNextTime = (): Date =>
    {
      const time = times.shift();

      if (time === undefined)
      {
        throw new Error('The clock was read more than twice.');
      }

      return new Date(time);
    };

    return runWithDownloadFallback<ChildProcessEnd>({
      workspace: params.workspace ?? workspace,
      commands: { sparing: ['bazel', 'sparing'], plain: ['bazel', 'plain'] },
      timeout: params.timeout ?? null,
      context: { now: readNextTime, report: recordEvent },
      run: async (command, timeout) =>
      {
        const end = ends.shift();

        if (end === undefined)
        {
          throw new Error('The spec holds no end for this run.');
        }

        runs.push({ command: command, timeout: timeout });
        expect(await isPathPresent(join(workspace.plan.workspaceFolderPath, SPEC_TAMPERED_FILE_NAME))).toBe(false);
        await writeFile(join(workspace.plan.workspaceFolderPath, SPEC_TAMPERED_FILE_NAME), '');

        return { success: true, value: end };
      },
      findOpenEnd: (end) =>
      {
        return hasSucceeded(end) ? null : end;
      },
      fallbackText: 'it ended the spec, so the spec runs',
    });
  };

  it('runs once when the sparing run left nothing open', async () =>
  {
    const end: ChildProcessEnd = { kind: 'exited', exitCode: 0 };

    const outcome = await runSpecFallback({ ends: [end] });

    expect(outcome).toEqual({ success: true, value: { sparing: end, plain: null } });
    expect(runs).toEqual([{ command: ['bazel', 'sparing'], timeout: null }]);
  });

  it('runs the plain command in a workspace written anew when the sparing run left something open', async () =>
  {
    const plainEnd: ChildProcessEnd = { kind: 'exited', exitCode: 0 };

    const outcome = await runSpecFallback({ ends: [specFailedEnd, plainEnd] });

    expect(outcome).toEqual({
      success: true,
      value: { sparing: specFailedEnd, plain: { success: true, value: plainEnd } },
    });
    expect(runs.map((run) => run.command)).toEqual([['bazel', 'sparing'], ['bazel', 'plain']]);
    expect(events).toEqual([{
      kind: 'notice',
      text:
        'Bazel exited with the code 1 before it ended the spec, so the spec runs once more without sparing downloads.',
    }]);
  });

  it.each<{ title: string; end: ChildProcessEnd; }>([
    { title: 'an interrupt', end: { kind: 'exited', exitCode: 8 } },
    { title: 'a kill', end: { kind: 'killed', signal: 'SIGKILL' } },
    { title: 'a timeout', end: { kind: 'timed-out', exitCode: null } },
  ])('runs nothing more after $title', async (testCase) =>
  {
    const outcome = await runSpecFallback({ ends: [testCase.end] });

    expect(outcome).toEqual({ success: true, value: { sparing: testCase.end, plain: null } });
    expect(events).toEqual([]);
  });

  it.each<{ title: string; times: number[]; afterMs: number; }>([
    { title: 'what the first left of the timeout', times: [1000, 5000], afterMs: 6000 },
    { title: 'a millisecond when the first took all of the timeout', times: [1000, 20_000], afterMs: 1 },
    { title: 'the whole timeout when the clock stepped back', times: [5000, 1000], afterMs: 10_000 },
  ])('gives the plain run $title', async (testCase) =>
  {
    await runSpecFallback({
      ends: [specFailedEnd, specFailedEnd],
      timeout: { afterMs: 10_000, graceMs: 7 },
      times: testCase.times,
    });

    expect(runs.map((run) => run.timeout)).toEqual([
      { afterMs: 10_000, graceMs: 7 },
      { afterMs: testCase.afterMs, graceMs: 7 },
    ]);
  });

  it('answers a workspace it cannot write anew as the error of the plain run', async () =>
  {
    const outcome = await runSpecFallback({
      ends: [specFailedEnd],
      workspace: {
        ...workspace,
        plan: {
          ...workspace.plan,
          rootSourceCopy: { ...workspace.plan.rootSourceCopy, packageFolderPath: '/nowhere/app' },
        },
      },
    });

    const { sparing, plain } = getSpecValue(outcome);

    expect(sparing).toEqual(specFailedEnd);
    expect(plain === null ? null : getSpecError(plain).code).toBe('file-system-failed');
    expect(runs).toHaveLength(1);
  });

  it('answers the error of a sparing run that never ran', async () =>
  {
    const error = { code: 'bazel-not-found', message: 'No Bazel.', fix: 'Install it.' } as const;

    const outcome = await runWithDownloadFallback<ChildProcessEnd>({
      workspace: workspace,
      commands: { sparing: ['bazel', 'sparing'], plain: ['bazel', 'plain'] },
      timeout: null,
      context: { now: () => new Date(0), report: recordEvent },
      run: () => Promise.resolve({ success: false, error: error }),
      findOpenEnd: (end) => end,
      fallbackText: 'it ended the spec, so the spec runs',
    });

    expect(outcome).toEqual({ success: false, error: error });
    expect(events).toEqual([]);
  });
});
