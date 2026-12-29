import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';

import type { BisectResult } from '../resolve/bisect/bisect-result.ts';
import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecMachine } from '../testing/locked-project.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { SpecVersions } from '../testing/version-prover.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { runSpecBellWith } from '../testing/command-run.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { createSpecCommit, createSpecRepository, runSpecGit, specGitEnvironment } from '../testing/git-repository.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { specAcceptedAnswer } from '../testing/proof-system.ts';
import { listLeftWorkFolders } from '../testing/resolved-packages.ts';
import {
  serveSpecArchives,
  serveSpecPackage,
  serveSpecToolchainList,
  serveSpecVersions,
} from '../testing/served-answers.ts';
import { serveSpecTarball } from '../testing/tarballs.ts';
import {
  createSpecVersionProver,
  isSpecVersionAtLeast,
  specRefusedAnswer,
  specUndecidedAnswer,
} from '../testing/version-prover.ts';

type AnswerProject = (versions: SpecVersions) => CheckAnswer;

const refuseFromBrokenGeometry: AnswerProject = (versions) =>
{
  return isSpecVersionAtLeast(versions['geometry'], '2.1.0') ? specRefusedAnswer : specAcceptedAnswer;
};

const serveSpecLibrary = (name: string, versions: string[]): void =>
{
  serveSpecVersions(versions.map((version) =>
  {
    return serveSpecTarball({
      manifest: buildSpecCrateManifest({ name: name, version: version, root: 'src/lib.rt' }),
      files: { 'src/lib.rt': `// ${name} ${version}\n` },
    });
  }));
};

const specManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '>=1.0.0', json: '^1.0.0' },
  rattle: SPEC_PIN,
});

type SpecUpdatedProject = {
  repositoryPath: string;
  // Below the repository.
  folderPath: string;
  // Of the commit before the update.
  earlierCommit: string;
  machine: SpecMachine;
  proofSystem: SpecProofSystem;
  // Runs the whole of bell with the arguments as a person types them, in the folder of the project where none is given.
  runBell: (argv: string[], cwd?: string, machine?: SpecMachine) => Promise<SpecBellRun>;
};

// A project whose last commit moved geometry from 1.0.0 to 3.0.0 and json from 1.0.0 to 1.2.0.
const createSpecUpdatedProject = async (
  answerProject: AnswerProject = refuseFromBrokenGeometry,
): Promise<SpecUpdatedProject> =>
{
  const repositoryPath = await createSpecRepository();
  const folderPath = join(repositoryPath, 'apps', 'app');
  const proofSystem = createSpecVersionProver({ answerProject: answerProject });
  // In CI an install takes a frozen lockfile.
  const machine = await createSpecMachine({
    cwd: folderPath,
    env: { ...specGitEnvironment, CI: '' },
    proofSystem: proofSystem,
  });
  const runBell: SpecUpdatedProject['runBell'] = (argv, cwd = folderPath, runMachine = machine) =>
  {
    return runSpecBellWith((params) =>
    {
      return {
        ...runMachine.buildContext({ isOffline: params.isOffline }),
        cwd: cwd,
        registryUrl: params.registryUrl,
      };
    }, argv);
  };

  serveSpecLibrary('geometry', ['1.0.0']);
  serveSpecLibrary('json', ['1.0.0']);
  await mkdir(folderPath, { recursive: true });
  await createSpecCommit(repositoryPath, {
    '.gitignore': '.rattlebell/\n',
    [`apps/app/${MANIFEST_FILE_NAME}`]: JSON.stringify(specManifest),
    'apps/app/src/main.rt': 'fn main() {}\n',
  });
  expect(await runBell(['install'])).toMatchObject({ exitStatus: 0 });

  const earlierCommit = await createSpecCommit(repositoryPath, {});

  serveSpecLibrary('geometry', ['1.0.0', '2.0.0', '2.1.0', '3.0.0']);
  serveSpecLibrary('json', ['1.0.0', '1.2.0']);
  expect(await runBell(['update'])).toMatchObject({ exitStatus: 0 });
  await createSpecCommit(repositoryPath, {});
  fakeRegistry.requests.splice(0);

  return {
    repositoryPath: repositoryPath,
    folderPath: folderPath,
    earlierCommit: earlierCommit,
    machine: machine,
    proofSystem: proofSystem,
    runBell: runBell,
  };
};

const parseResult = (run: SpecBellRun): BisectResult =>
{
  // What bell writes under --json for a run that found something.
  return (JSON.parse(run.stdout) as { result: BisectResult; }).result;
};

const parseError = (run: SpecBellRun): BellError =>
{
  expect(run.exitStatus).toBe(1);

  // What bell writes under --json for an error.
  return (JSON.parse(run.stdout) as { error: BellError; }).error;
};

const foundGeometry = {
  kind: 'found',
  culprits: [{ packages: [{ name: 'geometry', lastGoodVersion: '2.0.0', firstBadVersion: '2.1.0' }] }],
  restore: { kind: 'command', command: 'bell add geometry@2.0.0' },
};

const loadLockedVersions = async (project: SpecUpdatedProject): Promise<Record<string, unknown>> =>
{
  const lockfile = JSON.parse(await readFile(join(project.folderPath, LOCKFILE_FILE_NAME), 'utf8')) as {
    packages: Record<string, { version: string; }>;
  };

  return Object.fromEntries(Object.entries(lockfile.packages).map(([name, locked]) => [name, locked.version]));
};

const editProjectFile = async (
  project: SpecUpdatedProject,
  fileName: string,
  editContent: (content: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> =>
{
  const path = join(project.folderPath, fileName);
  const content = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;

  await writeFile(path, JSON.stringify(editContent(content)));
};

const expectNoWorkFolder = async (project: SpecUpdatedProject): Promise<void> =>
{
  expect(await listLeftWorkFolders(project.machine.buildContext({ isOffline: false }).store)).toEqual([]);
};

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecToolchainList([specListedRelease]);
  serveSpecArchives(specListedRelease);
});

describe('bell bisect', () =>
{
  it('finds the version since a commit, from a folder below the project, and changes no file', async () =>
  {
    const project = await createSpecUpdatedProject();
    const contentsBefore = await loadSpecFolderContents(project.repositoryPath);

    const run = await project.runBell(
      ['bisect', '--good', 'HEAD~1', '--timeout', '90', '--json'],
      join(project.folderPath, 'src'),
    );

    expect(run.exitStatus).toBe(2);
    expect(parseResult(run)).toMatchObject({
      earlier: { kind: 'commit', commit: project.earlierCommit },
      outcome: foundGeometry,
    });
    expect(new Set(project.proofSystem.proofRuns.map((proof) => proof.timeoutSeconds))).toEqual(new Set([90]));
    expect(await loadSpecFolderContents(project.repositoryPath)).toEqual(contentsBefore);
    await expectNoWorkFolder(project);
  });

  it('takes the path of a lockfile relative to the current folder, and needs no install', async () =>
  {
    const project = await createSpecUpdatedProject();
    const earlierPath = join(project.folderPath, 'src', 'earlier.lock');

    await writeFile(earlierPath, runSpecGit(project.folderPath, ['show', `HEAD~1:./${LOCKFILE_FILE_NAME}`]));
    await rm(join(project.folderPath, '.rattlebell'), { recursive: true });

    const run = await project.runBell(
      ['bisect', '--good', 'earlier.lock', '--json'],
      join(project.folderPath, 'src'),
    );

    expect(run.exitStatus).toBe(2);
    expect(parseResult(run)).toMatchObject({
      earlier: { kind: 'file', path: earlierPath },
      outcome: foundGeometry,
    });
    expect(await isPathPresent(join(project.folderPath, '.rattlebell'))).toBe(false);
  });

  it.each<{ title: string; answerProject: AnswerProject; exitStatus: number; kind: string; text: string; }>([
    {
      title: 'nothing is broken',
      answerProject: () => specAcceptedAnswer,
      exitStatus: 0,
      kind: 'nothing-broken',
      text: 'Nothing is broken',
    },
    {
      title: 'an update broke the proof',
      answerProject: refuseFromBrokenGeometry,
      exitStatus: 2,
      kind: 'found',
      text: 'geometry 2.1.0 breaks the proof',
    },
    {
      title: 'a proof it needs gives no answer',
      answerProject: () => specUndecidedAnswer,
      exitStatus: 3,
      kind: 'current-unanswered',
      text: 'No answer: nothing tells whether the project proves as it stands',
    },
    {
      title: 'the earlier versions are refused too',
      answerProject: () => specRefusedAnswer,
      exitStatus: 4,
      kind: 'project',
      text: 'The change lies in the project itself',
    },
  ])('exits with $exitStatus where $title', async (testCase) =>
  {
    const project = await createSpecUpdatedProject(testCase.answerProject);

    const run = await project.runBell(['bisect', '--good', 'HEAD~1']);
    const jsonRun = await project.runBell(['bisect', '--good', 'HEAD~1', '--json']);

    expect(run.exitStatus).toBe(testCase.exitStatus);
    expect(run.stdout).toContain(testCase.text);
    expect(jsonRun.exitStatus).toBe(testCase.exitStatus);
    expect(parseResult(jsonRun).outcome).toMatchObject({ kind: testCase.kind });
  });

  it('exits with 130 after an interrupt, and leaves every file as it was', async () =>
  {
    const project = await createSpecUpdatedProject((versions) =>
    {
      if (versions['geometry'] === '1.0.0')
      {
        process.emit('SIGINT', 'SIGINT');
      }

      return refuseFromBrokenGeometry(versions);
    });
    const contentsBefore = await loadSpecFolderContents(project.repositoryPath);

    const run = await project.runBell(['bisect', '--good', 'HEAD~1', '--json']);

    expect(run.exitStatus).toBe(130);
    expect(parseResult(run)).toMatchObject({ states: [{ answer: 'refused' }], outcome: { kind: 'interrupted' } });
    expect(await loadSpecFolderContents(project.repositoryPath)).toEqual(contentsBefore);
    await expectNoWorkFolder(project);
  });

  it('names a way back that brings the last version that proves', async () =>
  {
    const project = await createSpecUpdatedProject();
    const { outcome } = parseResult(await project.runBell(['bisect', '--good', 'HEAD~1', '--json']));

    expect(outcome).toMatchObject(foundGeometry);

    const commandText = outcome.kind === 'found' && outcome.restore.kind === 'command' ? outcome.restore.command : '';
    const added = await project.runBell(commandText.split(' ').slice(1));

    expect(added.exitStatus).toBe(0);
    expect(await loadLockedVersions(project)).toEqual({ geometry: '2.0.0', json: '1.2.0' });
    expect(await project.runBell(['bisect', '--good', 'HEAD~1'])).toMatchObject({ exitStatus: 0 });
  });

  it('names the registry of --registry in the way back', async () =>
  {
    const project = await createSpecUpdatedProject();

    const run = await project.runBell([
      'bisect',
      '--good',
      'HEAD~1',
      '--registry',
      'https://mirror.example',
      '--json',
    ]);

    expect(parseResult(run).outcome).toMatchObject({
      restore: { command: 'bell add --registry https://mirror.example geometry@2.0.0' },
    });
  });

  it('answers the same offline once the store holds every version, and sends no request', async () =>
  {
    const project = await createSpecUpdatedProject();
    const onlineRun = await project.runBell(['bisect', '--good', 'HEAD~1', '--json']);

    fakeRegistry.requests.splice(0);

    const offlineRun = await project.runBell(['bisect', '--good', 'HEAD~1', '--offline', '--json']);

    expect(offlineRun.exitStatus).toBe(2);
    expect(parseResult(offlineRun)).toEqual(parseResult(onlineRun));
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names offline what the store lacks for either lockfile, before any proof', async () =>
  {
    const project = await createSpecUpdatedProject();
    const emptyMachine = await createSpecMachine({
      cwd: project.folderPath,
      env: specGitEnvironment,
      proofSystem: project.proofSystem,
    });

    await copyFile(join(project.folderPath, LOCKFILE_FILE_NAME), join(project.folderPath, 'earlier.lock'));
    await editProjectFile(project, 'earlier.lock', (lockfile) =>
    {
      const packages = lockfile['packages'] as Record<string, unknown>;

      return { ...lockfile, packages: { ...packages, algebra: packages['json'] } };
    });

    const run = await project.runBell(
      ['bisect', '--good', 'earlier.lock', '--offline', '--json'],
      project.folderPath,
      emptyMachine,
    );

    expect(parseError(run)).toMatchObject({
      code: 'not-stored',
      message:
        'This run is offline, and this machine does not hold the document of algebra, the document of geometry, and the document of json.',
    });
    expect(project.proofSystem.proofRuns).toEqual([]);
  });
});

describe('the arguments of bell bisect', () =>
{
  it.each([
    {
      title: 'no --good, before any other fault',
      argv: ['--timeout', '0'],
      error: {
        code: 'invalid-request',
        message:
          'bell bisect needs the option --good, which names an earlier rattlebell.lock the project was proved with.',
        fix:
          'Run it as `bell bisect --good <commit or lockfile> [--timeout <seconds>]`, for instance `bell bisect --good HEAD~1`.',
      },
    },
    {
      title: 'an empty --good',
      argv: ['--good', ''],
      error: { code: 'invalid-request', message: 'The option --good is empty.' },
    },
    {
      title: 'a --timeout that is no whole number from 1',
      argv: ['--good', 'HEAD~1', '--timeout', '0'],
      error: {
        code: 'invalid-request',
        message: expect.stringContaining('--timeout takes a whole number of seconds from 1') as unknown,
      },
    },
    {
      title: 'a --good that is neither a file nor a commit',
      argv: ['--good', 'nowhere'],
      error: { code: 'earlier-lockfile-not-found' },
    },
    {
      title: 'a commit without a lockfile',
      argv: ['--good', 'HEAD~2'],
      error: { code: 'earlier-lockfile-not-found' },
    },
    {
      title: 'a file that is no lockfile',
      argv: ['--good', 'src/main.rt'],
      error: {
        code: 'invalid-lockfile',
        fix: 'Name another commit, or the path of another lockfile, with `--good`.',
      },
    },
  ])('refuse $title, without a request and without a proof', async ({ argv, error }) =>
  {
    const project = await createSpecUpdatedProject();

    expect(parseError(await project.runBell(['bisect', ...argv, '--json']))).toMatchObject(error);
    expect(fakeRegistry.requests).toEqual([]);
    expect(project.proofSystem.proofRuns).toEqual([]);
  });
});

describe('a project bell bisect cannot prove', () =>
{
  it.each<{
    title: string;
    breakProject: (project: SpecUpdatedProject) => Promise<void> | void;
    error: { code: string; fix: string; };
  }>([
    {
      title: 'has no lockfile',
      breakProject: (project) => rm(join(project.folderPath, LOCKFILE_FILE_NAME)),
      error: { code: 'lockfile-frozen', fix: '`bell install --no-frozen-lockfile`' },
    },
    {
      title: 'has a lockfile of bell before 0.9.0',
      breakProject: (project) =>
      {
        return editProjectFile(project, LOCKFILE_FILE_NAME, () => ({ formatVersion: 1, packages: {} }));
      },
      error: { code: 'invalid-lockfile', fix: '`bell install --no-frozen-lockfile`' },
    },
    {
      title: 'has a manifest the lockfile does not fit',
      breakProject: (project) =>
      {
        return editProjectFile(project, MANIFEST_FILE_NAME, (manifest) =>
        {
          return { ...manifest, dependencies: { geometry: '^1.0.0', json: '^1.0.0' } };
        });
      },
      error: { code: 'lockfile-frozen', fix: '`bell install --no-frozen-lockfile`' },
    },
    {
      title: 'has a lockfile without the pinned toolchain',
      breakProject: (project) =>
      {
        return editProjectFile(project, LOCKFILE_FILE_NAME, ({ formatVersion, packages }) =>
        {
          return { formatVersion: formatVersion, packages: packages };
        });
      },
      error: { code: 'lockfile-frozen', fix: '`bell install --no-frozen-lockfile`' },
    },
    {
      title: 'pins no toolchain',
      breakProject: async (project) =>
      {
        await editProjectFile(project, MANIFEST_FILE_NAME, (manifest) => ({ ...manifest, rattle: null }));
        await editProjectFile(project, LOCKFILE_FILE_NAME, ({ formatVersion, packages }) =>
        {
          return { formatVersion: formatVersion, packages: packages };
        });
      },
      error: { code: 'toolchain-not-pinned', fix: '`bell toolchain install`' },
    },
    {
      title: 'locks a version the platform refused',
      breakProject: () => serveSpecPackage('json', { version: '1.2.0', platform: 'refused' }),
      error: { code: 'version-not-accepted', fix: '`bell install --no-frozen-lockfile`' },
    },
  ])('says what helps where it $title', async ({ breakProject, error }) =>
  {
    const project = await createSpecUpdatedProject();

    await breakProject(project);

    expect(parseError(await project.runBell(['bisect', '--good', 'HEAD~1', '--json']))).toMatchObject({
      code: error.code,
      fix: expect.stringContaining(error.fix) as unknown,
    });
    expect(project.proofSystem.proofRuns).toEqual([]);
  });
});
