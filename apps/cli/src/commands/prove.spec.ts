import type { Lockfile } from '@rattlebell/contract/lockfile';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';
import type { ProveResult } from '../resolve/trial-outcome.ts';
import type { SpecBazelCommandRun, SpecBazelContainer, SpecBazelProject } from '../testing/bazel.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { createProofKitStore, PROOF_KIT_INTEGRITY_RECORD_PATH } from '../lib/toolchain-store.ts';
import {
  buildSpecBazelEnv,
  createSpecBazelContainer,
  createSpecBazelProject,
  runSpecBazelCommand,
} from '../testing/bazel.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts, SPEC_CONTAINER_HOST } from '../testing/command-context.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  arrangeSpecInstalledProject,
  buildSpecRegistryEntry,
  SPEC_LOCKED_TOOLCHAIN,
  specPinnedAppManifest,
} from '../testing/project-crates.ts';
import { createSpecRattleTree } from '../testing/rattle-tree.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { proveCommand } from './prove.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadManifest: vi.fn() };
});

vi.mock('../lib/project-files.ts', () =>
{
  return { loadInstalledProjectFiles: vi.fn() };
});

const EXAMPLE_PROOFS_PATH = join(
  import.meta.dirname,
  '../../../../examples/bell_example_greeting/proofs/Lib.antt',
);

const SPEC_OTHER_INTEGRITY = `sha256-${'B'.repeat(42)}A=`;

const UNANSWERED_GOAL_TEXT = `error: \`main\` has goals that proofs/ doesn't answer
 --> app/src/main.rt:1:1
    goal returns, line 2 : result ≡ 1
    to have the default tactic try every goal, put this line in proofs/Lib.antt:
      pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic

found 1 error
`;

const MISTAKE_AND_HOLE_TEXT = `error: \`lbt\` is not in scope
 --> app/specs/Lib.antt:7:20

error: this hole needs \`1 < 2\`
 --> app/proofs/Lib.antt:8:21

found 2 errors
`;

// Prints a text on stderr as Rattle does, without a program of the PATH.
const buildSpecFailingTrial = (text: string, exitCode: number): string =>
{
  return `while IFS= read -r line
do
  printf '%s\\n' "$line" >&2
done << 'END_OF_TEXT'
${text}
END_OF_TEXT
exit ${exitCode}
`;
};

const DAMAGED_TRIAL = buildSpecFailingTrial('cd: /output: No such file or directory', 1);

const loadSpecCalls = async (path: string): Promise<string[]> =>
{
  return await isPathPresent(path) ? (await readFile(path, 'utf8')).split('\n').slice(0, -1) : [];
};

const listSpecOutputLines = (events: CommandEvent[]): string[] =>
{
  return events.flatMap((event) => event.kind === 'compiler-output' ? [event.line] : []);
};

const FIRST_ROUND_CALLS = ['--version', 'run'];

describe('proveCommand', () =>
{
  let project: SpecBazelProject;
  let proofKits: ProofKitStore;
  let proofKitRecordPath: string;

  beforeEach(async () =>
  {
    project = await createSpecBazelProject();
    arrangeSpecInstalledProject({
      projectFolderPath: project.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });
    proofKits = createProofKitStore(await createTemporaryFolder());

    const treeFolderPath = proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN);

    proofKitRecordPath = join(treeFolderPath, PROOF_KIT_INTEGRITY_RECORD_PATH);
    await createSpecRattleTree(treeFolderPath);
    await mkdir(dirname(proofKitRecordPath), { recursive: true });
    await writeFile(proofKitRecordPath, `${SPEC_LOCKED_TOOLCHAIN.integrity}\n`);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  const runSpecProve = (params: {
    env?: Record<string, string>;
    only?: string;
    isDefaultTacticWritten?: boolean;
    host?: CommandContext['host'];
  } = {}): Promise<SpecBazelCommandRun<ProveResult>> =>
  {
    const { env, only, isDefaultTacticWritten, ...run } = params;
    const storeEnv = Object.fromEntries(
      Object.entries(buildSpecBazelEnv(project, {})).filter(([name]) => name !== 'RATTLE_HOME'),
    );

    return runSpecBazelCommand({
      ...run,
      command: proveCommand,
      options: { only: only ?? null, 'default-tactic': isDefaultTacticWritten ?? false },
      project: project,
      env: { ...storeEnv, ...env },
      proofKits: proofKits,
    });
  };

  const arrangeSpecLockfile = (geometryEntry: Record<string, unknown>): void =>
  {
    const lockfile: Lockfile = lockfileSchema.parse({
      formatVersion: 1,
      toolchain: SPEC_LOCKED_TOOLCHAIN,
      packages: { geometry: geometryEntry },
    });

    vi.mocked(loadInstalledProjectFiles).mockResolvedValue({
      success: true,
      value: {
        project: { folderPath: project.projectFolderPath, manifest: specPinnedAppManifest },
        lockfile: lockfile,
      },
    });
  };

  it('prepares the first round and proves, and starts no Bazel in the second', async () =>
  {
    const first = await runSpecProve();

    expect(first.outcome).toEqual({
      success: true,
      value: { goals: [], mistakes: [], unprintedErrorCount: 0, reports: [] },
    });
    expect(first.events).toEqual([
      { kind: 'activity', label: 'Preparing the trial with Bazel', progress: null },
      { kind: 'activity', label: 'Trying the goals of the project', progress: null },
    ]);
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
    expect((await readFile(project.argumentsPath, 'utf8')).trimEnd().split('\n').at(-1)).toBe('//app:app.dev');

    const second = await runSpecProve();

    expect(second.outcome).toEqual(first.outcome);
    expect(second.events).toEqual([{ kind: 'activity', label: 'Trying the goals of the project', progress: null }]);
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
    expect(await loadSpecCalls(project.trialCallsPath)).toHaveLength(2);
  });

  it('reads an edit of a source without a new preparation', async () =>
  {
    await runSpecProve();
    await writeFile(join(project.projectFolderPath, 'src/main.rt'), 'fn main() { }\n');
    await runSpecProve();

    const workspaceSourcePath = join(project.projectFolderPath, '.rattlebell/prove/workspace/app/src/main.rt');

    expect(await readFile(workspaceSourcePath, 'utf8')).toBe('fn main() { }\n');
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
  });

  it.each<{ title: string; change: () => Promise<void>; }>([
    {
      title: 'a new source file',
      change: () => writeFolderFiles(project.projectFolderPath, { 'src/extra.rt': 'fn extra() {}\n' }),
    },
    {
      title: 'a changed lockfile',
      change: () =>
      {
        arrangeSpecLockfile({ ...buildSpecRegistryEntry([]), integrity: SPEC_OTHER_INTEGRITY });

        return Promise.resolve();
      },
    },
    {
      title: 'a changed proof kit',
      change: () => writeFile(proofKitRecordPath, `${SPEC_OTHER_INTEGRITY}\n`),
    },
  ])('prepares anew after $title, and keeps that preparation', async (testCase) =>
  {
    await runSpecProve();
    await testCase.change();
    await runSpecProve();

    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);

    await runSpecProve();

    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
  });

  it('prepares each round with the tree of RATTLE_HOME', async () =>
  {
    await runSpecProve({ env: { RATTLE_HOME: project.rattleTreePath } });
    await runSpecProve({ env: { RATTLE_HOME: project.rattleTreePath } });

    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
  });

  it('prepares each round with a path package', async () =>
  {
    arrangeSpecLockfile({ source: 'path', path: '.rattlebell/crates/geometry', dependencies: [] });
    await runSpecProve();
    await runSpecProve();

    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
  });

  it('prepares anew once when the kept script is gone', async () =>
  {
    await runSpecProve();
    await rm(join(project.projectFolderPath, '.rattlebell/prove/trial.sh'));

    const run = await runSpecProve();

    expect(run.outcome.success).toBe(true);
    expect(listSpecNoticeTexts(run.events)).toEqual([
      'The kept preparation gave no answer of Rattle, so bell prove prepares the trial anew.',
    ]);
    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
  });

  it.each([
    { title: 'crashes', trial: 'exit 139\n' },
    { title: 'prints a text of no form', trial: DAMAGED_TRIAL },
  ])('prepares anew once when the trial of a kept preparation $title', async (testCase) =>
  {
    const markPath = join(project.projectFolderPath, 'damaged-once');

    await runSpecProve();
    await writeFile(
      project.trialPath,
      `if [ ! -f '${markPath}' ]
then
  : > '${markPath}'
  ${testCase.trial}
fi
`,
    );

    const run = await runSpecProve();

    expect(run.outcome.success).toBe(true);
    expect(listSpecOutputLines(run.events)).toEqual([]);
    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
    expect(await loadSpecCalls(project.trialCallsPath)).toHaveLength(3);
  });

  it('prepares anew once and no more when the trial stays without an answer', async () =>
  {
    await runSpecProve();
    await writeFile(project.trialPath, DAMAGED_TRIAL);

    const run = await runSpecProve();

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'build-failed' } });
    expect(listSpecOutputLines(run.events)).toEqual(['cd: /output: No such file or directory']);
    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
    expect(await loadSpecCalls(project.trialCallsPath)).toHaveLength(3);
  });

  it.each([
    { title: 'crashes', exitCode: 139 },
    { title: 'prints a text of no form', exitCode: 1 },
  ])('fails with the lines of the trial when that of a fresh preparation $title', async (testCase) =>
  {
    await writeFile(project.trialPath, buildSpecFailingTrial('the prover gave up', testCase.exitCode));

    const run = await runSpecProve();

    expect(run.outcome).toMatchObject({
      success: false,
      error: {
        code: 'build-failed',
        message: `The trial exited with the code ${testCase.exitCode} without an answer of Rattle.`,
      },
    });
    expect(listSpecOutputLines(run.events)).toEqual(['the prover gave up']);
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
  });

  it('runs nothing further after an interrupt of the trial', async () =>
  {
    await runSpecProve();
    await writeFile(project.trialPath, 'kill -INT $$\n');

    const run = await runSpecProve();

    expect(run.outcome).toMatchObject({
      success: false,
      error: {
        code: 'build-failed',
        message: 'The trial was killed by the signal SIGINT without an answer of Rattle.',
      },
    });
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
    expect(await loadSpecCalls(project.trialCallsPath)).toHaveLength(2);
  });

  it('runs nothing further after an interrupt of the preparation, and keeps none', async () =>
  {
    const run = await runSpecProve({ env: { SPEC_BAZEL_EXIT_CODE: '8' } });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'build-failed' } });
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
    expect(await loadSpecCalls(project.trialCallsPath)).toEqual([]);

    await runSpecProve();

    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
  });

  it('prepares once more without sparing downloads when the first preparation fails', async () =>
  {
    const run = await runSpecProve({ env: { SPEC_BAZEL_EXIT_CODE: '48', SPEC_BAZEL_PLAIN_EXIT_CODE: '0' } });

    expect(run.outcome.success).toBe(true);
    expect(listSpecNoticeTexts(run.events)).toEqual([
      'Bazel exited with the code 48 before the trial was prepared, so bell prove prepares once more without sparing downloads.',
    ]);
    expect(listSpecOutputLines(run.events)).toEqual([]);
    expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, 'run']);
  });

  it('answers build-failed with the lines of Bazel when both preparations fail, and keeps none', async () =>
  {
    await runSpecProve();
    await writeFolderFiles(project.projectFolderPath, { 'src/extra.rt': 'fn extra() {}\n' });

    const run = await runSpecProve({ env: { SPEC_BAZEL_EXIT_CODE: '1' } });

    expect(run.outcome).toMatchObject({
      success: false,
      error: {
        code: 'build-failed',
        message: 'Bazel exited with the code 1 before the trial was prepared.',
      },
    });
    expect(listSpecOutputLines(run.events).toSorted()).toEqual([
      'bazel says err',
      'bazel says err',
      'bazel says out',
      'bazel says out',
    ]);
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/prove/trial.sh'))).toBe(false);
    expect(await isPathPresent(join(project.projectFolderPath, '.rattlebell/prove/preparation-key'))).toBe(false);
  });

  it('answers the fault of the probe of the version', async () =>
  {
    const run = await runSpecProve({ env: { SPEC_BAZEL_VERSION: '8.4.2' } });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'bazel-version-mismatch' } });
    expect(await loadSpecCalls(project.callsPath)).toEqual(['--version']);
  });

  it('hands --only to the trial and keeps the preparation for another prefix', async () =>
  {
    await runSpecProve({ only: 'max' });
    await runSpecProve({ only: 'half' });

    expect(await loadSpecCalls(project.trialCallsPath)).toEqual(['--only max', '--only half']);
    expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
  });

  it('writes the proofs of the example under --default-tactic when the project has none', async () =>
  {
    const run = await runSpecProve({ isDefaultTacticWritten: true });
    const proofsText = await readFile(join(project.projectFolderPath, 'proofs/Lib.antt'), 'utf8');

    expect(run.outcome.success).toBe(true);
    expect(proofsText).toBe(await readFile(EXAMPLE_PROOFS_PATH, 'utf8'));
    expect(
      await readFile(join(project.projectFolderPath, '.rattlebell/prove/workspace/app/proofs/Lib.antt'), 'utf8'),
    ).toBe(proofsText);
    expect(listSpecNoticeTexts(run.events)).toEqual(['Wrote proofs/Lib.antt, whose default tactic tries every goal.']);
  });

  it('leaves the proofs of the project under --default-tactic, says so, and proves', async () =>
  {
    await writeFolderFiles(project.projectFolderPath, { 'proofs/Lib.antt': 'own proofs\n' });
    await writeFile(project.trialPath, buildSpecFailingTrial(UNANSWERED_GOAL_TEXT, 1));

    const run = await runSpecProve({ isDefaultTacticWritten: true });

    expect(getSpecValue(run.outcome).goals).toHaveLength(1);
    expect(await readFile(join(project.projectFolderPath, 'proofs/Lib.antt'), 'utf8')).toBe('own proofs\n');
    expect(listSpecNoticeTexts(run.events)).toEqual([
      'proofs/Lib.antt exists, so --default-tactic leaves it as it is.',
    ]);
  });

  it('names --default-tactic when Rattle advises its line and the project has no proofs/Lib.antt', async () =>
  {
    await writeFile(project.trialPath, buildSpecFailingTrial(UNANSWERED_GOAL_TEXT, 1));

    const run = await runSpecProve();

    expect(listSpecNoticeTexts(run.events)).toEqual([expect.stringContaining('`bell prove --default-tactic`')]);
  });

  it('says that no goal is open, names bell check, and exits with 0', async () =>
  {
    const result = getSpecValue((await runSpecProve()).outcome);

    expect(proveCommand.text(result)).toBe('No goal open.\nOnly `bell check` gives the verdict.');
    expect(proveCommand.exitStatus?.(result)).toBe(0);
  });

  it('answers an open goal with the report of Rattle, and exits with 2', async () =>
  {
    await writeFile(project.trialPath, buildSpecFailingTrial(UNANSWERED_GOAL_TEXT, 1));

    const result = getSpecValue((await runSpecProve()).outcome);
    const report = `error: \`main\` has goals that proofs/ doesn't answer
 --> src/main.rt:1:1
    goal returns, line 2 : result ≡ 1
    to have the default tactic try every goal, put this line in proofs/Lib.antt:
      pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic`;

    expect(JSON.parse(JSON.stringify(result))).toEqual({
      goals: [
        {
          kind: 'goal',
          function: 'main',
          name: 'main-returns',
          statement: 'result ≡ 1',
          path: 'src/main.rt',
          line: 2,
        },
      ],
      mistakes: [],
      unprintedErrorCount: 0,
      reports: [report],
    });
    expect(proveCommand.text(result)).toBe(`${report}

1 open goal.
Only \`bell check\` gives the verdict.`);
    expect(proveCommand.exitStatus?.(result)).toBe(2);
  });

  it('lists a mistake and a hole of one trial, and exits with 1', async () =>
  {
    await writeFile(
      project.trialPath,
      buildSpecFailingTrial(MISTAKE_AND_HOLE_TEXT.replace('found 2 errors', 'found 5 errors'), 1),
    );

    const result = getSpecValue((await runSpecProve()).outcome);

    expect(result).toMatchObject({
      goals: [{ kind: 'hole', statement: '1 < 2', path: 'proofs/Lib.antt', line: 8, column: 21 }],
      mistakes: [{ message: '`lbt` is not in scope', place: { path: 'specs/Lib.antt', line: 7, column: 20 } }],
      unprintedErrorCount: 3,
    });
    expect(proveCommand.text(result)).toContain(
      '\n\n1 hole, 1 mistake, 3 more errors that Rattle did not print.\nOnly `bell check` gives the verdict.',
    );
    expect(proveCommand.exitStatus?.(result)).toBe(1);
  });

  it('leaves the files of a running bell check as they are', async () =>
  {
    const checkFilePath = join(project.projectFolderPath, '.rattlebell/check/workspace/app/src/main.rt');

    await mkdir(dirname(checkFilePath), { recursive: true });
    await writeFile(checkFilePath, 'under check\n');
    await runSpecProve();

    expect(await readFile(checkFilePath, 'utf8')).toBe('under check\n');
  });

  describe('on a host that runs the compiler in a container', () =>
  {
    let container: SpecBazelContainer;

    beforeEach(async () =>
    {
      container = await createSpecBazelContainer(project);
    });

    const runSpecContainerProve = (
      values: Record<string, string> = {},
    ): Promise<SpecBazelCommandRun<ProveResult>> =>
    {
      return runSpecProve({
        env: { PATH: `${container.dockerFolderPath}:/usr/bin:/bin`, ...values },
        host: SPEC_CONTAINER_HOST,
      });
    };

    it('prepares and proves in containers, and starts no Bazel in the second round', async () =>
    {
      const first = await runSpecContainerProve();
      const second = await runSpecContainerProve();
      const dockerCalls = await readFile(container.dockerCallsPath, 'utf8');

      expect(first.outcome.success).toBe(true);
      expect(second.outcome).toEqual(first.outcome);
      expect(dockerCalls).toContain('trial.sh');
      expect(await loadSpecCalls(project.callsPath)).toEqual(FIRST_ROUND_CALLS);
      expect(await loadSpecCalls(project.trialCallsPath)).toHaveLength(2);
    });

    it('prepares anew once when Docker finds no kept script', async () =>
    {
      await runSpecContainerProve();
      await rm(join(project.projectFolderPath, '.rattlebell/prove/trial.sh'));

      const run = await runSpecContainerProve();

      expect(run.outcome.success).toBe(true);
      expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, ...FIRST_ROUND_CALLS]);
    });

    it('names the fault of the machine that killed the trial of a fresh preparation', async () =>
    {
      await writeFile(project.trialPath, buildSpecFailingTrial('Killed', 137));

      const run = await runSpecContainerProve();

      expect(run.outcome).toMatchObject({ success: false, error: { code: 'docker-build-aborted' } });
      expect(listSpecOutputLines(run.events)).toEqual(['Killed']);
    });

    it('names the fault of the machine that ended both preparations', async () =>
    {
      const run = await runSpecContainerProve({ SPEC_BAZEL_EXIT_CODE: '33' });

      expect(run.outcome).toMatchObject({ success: false, error: { code: 'docker-build-aborted' } });
      expect(await loadSpecCalls(project.callsPath)).toEqual([...FIRST_ROUND_CALLS, 'run']);
    });
  });
});
