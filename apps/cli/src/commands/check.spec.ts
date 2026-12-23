import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CheckCommandResult } from '@rattlebell/contract/command-json';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';
import type { CheckPlan } from '../resolve/check-plan.ts';
import type { CheckResult } from './check.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { checkCommandResultSchema } from '@rattlebell/contract/command-json';

import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { createPackageStore } from '../lib/store.ts';
import { createProofKitStore, PROOF_KIT_INTEGRITY_RECORD_PATH } from '../lib/toolchain-store.ts';
import { planCheck } from '../resolve/check-plan.ts';
import { buildSpecBodiesFile, GLOBAL_BODIES } from '../resolve/open-assumptions.fixtures.ts';
import {
  buildSpecCommandContextFromFetch,
  SPEC_BELL_VERSION,
  SPEC_CONTAINER_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_UNSUPPORTED_HOST,
} from '../testing/command-context.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { createSpecProgram } from '../testing/program.ts';
import {
  arrangeSpecInstalledProject,
  SPEC_INTEGRITY,
  SPEC_LOCKED_TOOLCHAIN,
  specAppLockfile,
  specAppManifest,
  specGeometryManifest,
  specPinnedAppManifest,
} from '../testing/project-crates.ts';
import { createSpecRattleTree, SPEC_BAZEL_VERSION } from '../testing/rattle-tree.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { checkCommand } from './check.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadProject: vi.fn(), loadManifest: vi.fn() };
});

vi.mock('../lib/lockfile.ts', () =>
{
  return { loadInstalledLockfile: vi.fn() };
});

type SpecFixture = {
  projectFolderPath: string;
  geometryFolderPath: string;
  rattleTreePath: string;
  bazelFolderPath: string;
  argumentsPath: string;
  eventsPath: string;
  // Where Bazel names its outputs on the native route.
  outputFolderPath: string;
};

// A fake of Bazel: --version prints the version of SPEC_BAZEL_VERSION, or sleeps under SPEC_BAZEL_VERSION_SLEEP; build
// writes the events of the fixture to the file its argument names, prints a line on each stream, and exits with
// SPEC_BAZEL_EXIT_CODE, or sleeps under SPEC_BAZEL_SLEEP.
const buildFakeBazelScript = (params: {
  argumentsPath: string;
  eventsPath: string;
}): string =>
{
  return `if [ "$1" = "--version" ]
then
  if [ -n "$SPEC_BAZEL_VERSION_SLEEP" ]
  then
    exec /bin/sleep 30
  fi
  echo "bazel $SPEC_BAZEL_VERSION"
  exit 0
fi
: > '${params.argumentsPath}'
for argument in "$@"
do
  printf '%s\\n' "$argument" >> '${params.argumentsPath}'
  case "$argument" in
    --build_event_json_file=*) events_path="\${argument#--build_event_json_file=}" ;;
  esac
done
if [ -n "$SPEC_BAZEL_SLEEP" ]
then
  exec /bin/sleep 30
fi
while IFS= read -r line
do
  printf '%s\\n' "$line"
done < '${params.eventsPath}' > "$events_path"
echo 'bazel says out'
echo 'bazel says err' >&2
exit "$SPEC_BAZEL_EXIT_CODE"
`;
};

const createSpecFixture = async (): Promise<SpecFixture> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const rattleTreePath = await createTemporaryFolder();
  const geometryFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');
  const argumentsPath = join(projectFolderPath, 'bazel-arguments');
  const eventsPath = join(projectFolderPath, 'bazel-events');
  const bazelScript = buildFakeBazelScript({ argumentsPath: argumentsPath, eventsPath: eventsPath });

  await createSpecRattleTree(rattleTreePath);

  const fixture: SpecFixture = {
    projectFolderPath: projectFolderPath,
    geometryFolderPath: geometryFolderPath,
    rattleTreePath: rattleTreePath,
    bazelFolderPath: await createSpecProgram('bazel', bazelScript),
    argumentsPath: argumentsPath,
    eventsPath: eventsPath,
    outputFolderPath: join(projectFolderPath, 'bazel-output'),
  };

  await mkdir(join(projectFolderPath, 'src'));
  await writeFile(join(projectFolderPath, 'src', 'main.rt'), 'fn main() {}\n');
  await mkdir(join(geometryFolderPath, 'src'), { recursive: true });
  await mkdir(join(geometryFolderPath, 'proofs'));
  await writeFile(join(geometryFolderPath, 'src', 'lib.rt'), 'pub fn area() {}\n');
  await writeFile(join(geometryFolderPath, 'proofs', 'area.antt'), 'theorem area\n');
  await writeFile(join(geometryFolderPath, 'BUILD.bazel'), 'genrule(name = "steal")\n');
  await writeFile(join(geometryFolderPath, 'README.md'), 'Geometry.\n');
  await writeFile(fixture.eventsPath, '');

  return fixture;
};

const buildSpecEnv = (fixture: SpecFixture, values: Record<string, string>): Record<string, string> =>
{
  return {
    PATH: fixture.bazelFolderPath,
    RATTLE_HOME: fixture.rattleTreePath,
    SPEC_BAZEL_VERSION: SPEC_BAZEL_VERSION,
    SPEC_BAZEL_EXIT_CODE: '0',
    ...values,
  };
};

type SpecCheckRun = {
  outcome: Awaited<ReturnType<typeof checkCommand.run>>;
  events: CommandEvent[];
};

const runSpecCheck = async (params: {
  fixture: SpecFixture;
  env: Record<string, string>;
  timeout?: string;
  proofKits?: ProofKitStore;
  host?: CommandContext['host'];
}): Promise<SpecCheckRun> =>
{
  const events: CommandEvent[] = [];
  const context = buildSpecCommandContextFromFetch({
    cwd: params.fixture.projectFolderPath,
    env: params.env,
    fetch: fetch,
    store: createPackageStore('/nowhere/store'),
    proofKits: params.proofKits ?? createProofKitStore(await createTemporaryFolder()),
    host: params.host ?? SPEC_SUPPORTED_HOST,
    report: (event) =>
    {
      events.push(event);
    },
  });

  const outcome = await checkCommand.run(
    { options: { timeout: params.timeout ?? null }, positionals: [] },
    context,
  );

  return { outcome: outcome, events: events };
};

const planSpecCheck = (fixture: SpecFixture): CheckPlan =>
{
  const plan = planCheck({
    lockfile: specAppLockfile,
    rootManifest: specAppManifest,
    crateManifests: { [specGeometryManifest.name]: specGeometryManifest },
    projectFolderPath: fixture.projectFolderPath,
    rattleTreePath: fixture.rattleTreePath,
    x86ModelPath: null,
    bazelVersionText: `${SPEC_BAZEL_VERSION}\n`,
  });

  if (!plan.success)
  {
    throw new Error('The spec plan failed.');
  }

  return plan.value;
};

// The result as the --json output of bell check carries it, read back as a program reads it.
const parseSpecCheckResultJson = (result: CheckResult): CheckCommandResult =>
{
  return checkCommandResultSchema.parse(JSON.parse(JSON.stringify(result)));
};

const writeSpecBuildEvents = async (fixture: SpecFixture, events: unknown[]): Promise<void> =>
{
  await writeFile(fixture.eventsPath, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
};

const buildTargetCompletedEvent = (label: string): unknown =>
{
  return { id: { targetCompleted: { label: label } }, completed: { success: true } };
};

// A null stderrPath stands for an action without a stderr, as a signal leaves it.
const buildFailedActionEvent = (params: {
  label: string;
  mnemonic: string;
  spawnExitCode: number;
  stderrPath: string | null;
}): unknown =>
{
  const action: Record<string, unknown> = {
    type: params.mnemonic,
    exitCode: 1,
    failureDetail: { spawn: { code: 'NON_ZERO_EXIT', spawnExitCode: params.spawnExitCode } },
  };

  if (params.stderrPath !== null)
  {
    action.stderr = { uri: pathToFileURL(params.stderrPath).href };
  }

  return { id: { actionCompleted: { label: params.label } }, action: action };
};

const GLOBAL_BODIES_FILE_NAME = 'external/rattle+/library/global/global.rtb';
const GEOMETRY_BODIES_FILE_NAME = 'geometry/geometry.rtb';

const SPEC_CLOSED_GEOMETRY_BODIES = buildSpecBodiesFile('geometry', []);
const SPEC_OPEN_GEOMETRY_BODIES = buildSpecBodiesFile('geometry', [29, 'geometry::extern-claimed_area', 1]);

// Writes the bodies files Bazel names below outputFolderPath.
const writeSpecBodiesFiles = async (outputFolderPath: string, geometryBodies: Uint8Array): Promise<void> =>
{
  const bodiesFiles = [
    { name: GLOBAL_BODIES_FILE_NAME, bodies: GLOBAL_BODIES },
    { name: GEOMETRY_BODIES_FILE_NAME, bodies: geometryBodies },
  ];

  for (const bodiesFile of bodiesFiles)
  {
    const path = join(outputFolderPath, bodiesFile.name);

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bodiesFile.bodies);
  }
};

const buildBodiesFilesEvent = (outputFolderPath: string): unknown =>
{
  const names = [GLOBAL_BODIES_FILE_NAME, GEOMETRY_BODIES_FILE_NAME];

  return {
    id: { namedSet: { id: '1' } },
    namedSetOfFiles: {
      files: names.map((name) =>
      {
        return { name: name, uri: pathToFileURL(join(outputFolderPath, name)).href };
      }),
    },
  };
};

// What every result of bell check says it was made with, under RATTLE_HOME.
const SPEC_CHECK_MADE_WITH = {
  target: 'x86_64-linux',
  provenance: {
    checkRule: 2,
    toolchainIntegrity: null,
    proofKitIntegrity: null,
    bellVersion: SPEC_BELL_VERSION,
  },
};

const SPEC_GEOMETRY_VERSION = '1.0.0';

describe('checkCommand', () =>
{
  let fixture: SpecFixture;

  beforeEach(async () =>
  {
    fixture = await createSpecFixture();
    arrangeSpecInstalledProject({ projectFolderPath: fixture.projectFolderPath, projectManifest: specAppManifest });
    await writeSpecBodiesFiles(fixture.outputFolderPath, SPEC_CLOSED_GEOMETRY_BODIES);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  it('accepts every package Bazel built, writes the workspace of the plan, and passes on each line of Bazel', async () =>
  {
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(fixture.outputFolderPath),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildTargetCompletedEvent('//app:app'),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });
    const plan = planSpecCheck(fixture);

    expect(run.outcome).toEqual({
      success: true,
      value: {
        ...SPEC_CHECK_MADE_WITH,
        packages: [
          { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'accepted' },
          { name: 'app', version: '1.0.0', state: 'accepted' },
        ],
      },
    });

    if (!run.outcome.success)
    {
      throw new Error('The check failed.');
    }

    expect(checkCommand.exitStatus?.(run.outcome.value)).toBe(0);
    expect(checkCommand.text(run.outcome.value)).toBe(`geometry 1.0.0: accepted
app 1.0.0: accepted
2 packages: 2 accepted, 0 refused, 0 undecided.`);
    expect(run.events).toEqual([
      { kind: 'activity', label: 'Checking 2 crates with Bazel', progress: null },
      { kind: 'compiler-output', stream: 'stdout', line: 'bazel says out' },
      { kind: 'compiler-output', stream: 'stderr', line: 'bazel says err' },
    ]);
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(`${plan.bazelCommand.slice(1).join('\n')}\n`);

    for (const file of plan.files)
    {
      expect(await readFile(join(plan.workspaceFolderPath, file.relativePath), 'utf8')).toBe(file.text);
    }

    expect(await readFile(join(plan.workspaceFolderPath, 'geometry', 'src', 'lib.rt'), 'utf8')).toBe(
      'pub fn area() {}\n',
    );
    expect(await readFile(join(plan.workspaceFolderPath, 'geometry', 'proofs', 'area.antt'), 'utf8')).toBe(
      'theorem area\n',
    );
    expect(await readFile(join(plan.workspaceFolderPath, 'app', 'src', 'main.rt'), 'utf8')).toBe('fn main() {}\n');
  });

  it('copies no build file and no other file of a package into the workspace, and keeps none of an earlier run', async () =>
  {
    const plan = planSpecCheck(fixture);
    const staleFilePath = join(plan.workspaceFolderPath, 'geometry', 'src', 'stale.rt');

    await mkdir(join(plan.workspaceFolderPath, 'geometry', 'src'), { recursive: true });
    await writeFile(staleFilePath, 'left by an earlier run\n');

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });
    const geometryBuildFile = plan.files.find((file) => file.relativePath === 'geometry/BUILD.bazel');

    expect(run.outcome.success).toBe(true);
    expect(await readFile(join(plan.workspaceFolderPath, 'geometry', 'BUILD.bazel'), 'utf8')).toBe(
      geometryBuildFile?.text,
    );
    expect(geometryBuildFile?.text).not.toContain('steal');
    expect(await isPathPresent(join(plan.workspaceFolderPath, 'geometry', 'README.md'))).toBe(false);
    expect(await isPathPresent(staleFilePath)).toBe(false);
  });

  it('refuses a package whose proving step names a failed goal, and exits with 2', async () =>
  {
    const stderrPath = join(fixture.projectFolderPath, 'theorem-stderr');
    const plan = planSpecCheck(fixture);

    // The form of Rattle 3237c14 for a goal that no proof answers.
    await writeFile(
      stderrPath,
      `error: \`main\` has goals that proofs/ doesn't answer
 --> ${plan.workspaceFolderPath}/app/src/main.rt:3:5
    goal main_terminates
`,
    );
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(fixture.outputFolderPath),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleTheorem',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    if (!run.outcome.success)
    {
      throw new Error('The check failed.');
    }

    expect(run.outcome.value.packages).toEqual([
      { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'accepted' },
      {
        name: 'app',
        version: '1.0.0',
        state: 'refused',
        refusal: {
          kind: 'goal-failed',
          step: 'theorem',
          goal: 'main_terminates',
          place: { path: 'src/main.rt', line: 3, column: 5 },
        },
      },
    ]);
    expect(checkCommand.exitStatus?.(run.outcome.value)).toBe(2);
    expect(checkCommand.text(run.outcome.value)).toBe(`geometry 1.0.0: accepted
app 1.0.0: refused in the theorem step, goal main_terminates at src/main.rt:3:5
2 packages: 1 accepted, 1 refused, 0 undecided.`);
    expect(parseSpecCheckResultJson(run.outcome.value)).toEqual(run.outcome.value);
  });

  it('leaves a package undecided whose compiling step failed, with the diagnostic, and exits with 3', async () =>
  {
    const stderrPath = join(fixture.projectFolderPath, 'object-stderr');

    await writeFile(stderrPath, 'the linker gave up\n');
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(fixture.outputFolderPath),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleObject',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    if (!run.outcome.success)
    {
      throw new Error('The check failed.');
    }

    expect(run.outcome.value.packages[1]).toEqual({
      name: 'app',
      version: '1.0.0',
      state: 'undecided',
      cause: { kind: 'step-failed', mnemonic: 'RattleObject', diagnostic: 'the linker gave up\n' },
    });
    expect(checkCommand.exitStatus?.(run.outcome.value)).toBe(3);
    expect(checkCommand.text(run.outcome.value)).toBe(`geometry 1.0.0: accepted
app 1.0.0: undecided, the step RattleObject failed
2 packages: 1 accepted, 0 refused, 1 undecided.`);
    expect(parseSpecCheckResultJson(run.outcome.value)).toEqual(run.outcome.value);
  });

  it('refuses a library for what its verdict and its bodies file name, and accepts the crate above it by its own verdict', async () =>
  {
    const stderrPath = join(fixture.projectFolderPath, 'verdict-stderr');

    await writeSpecBodiesFiles(fixture.outputFolderPath, SPEC_OPEN_GEOMETRY_BODIES);
    await writeFile(
      stderrPath,
      `error: the program needs \`geometry::now\`, which is foreign or which its crate's theorem leaves out

    \`geometry\` uses it, and isn't sliced, so all of it counts

found 1 error
`,
    );
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(fixture.outputFolderPath),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildFailedActionEvent({
        label: '//verdict/geometry:verdict',
        mnemonic: 'RattleVerdict',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
      buildTargetCompletedEvent('//app:app'),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    if (!run.outcome.success)
    {
      throw new Error('The check failed.');
    }

    expect(run.outcome.value.packages).toEqual([
      {
        name: 'geometry',
        version: SPEC_GEOMETRY_VERSION,
        state: 'refused',
        refusal: {
          kind: 'assumption-open',
          assumptions: [
            { kind: 'foreign', name: 'geometry::now' },
            { kind: 'extern-item', name: 'geometry::claimed_area' },
          ],
        },
      },
      { name: 'app', version: '1.0.0', state: 'accepted' },
    ]);
    expect(checkCommand.exitStatus?.(run.outcome.value)).toBe(2);
    expect(checkCommand.text(run.outcome.value)).toBe(
      `geometry 1.0.0: refused, since nothing proves geometry::now (a foreign function), geometry::claimed_area (an extern "Rattle" declaration)
app 1.0.0: accepted
2 packages: 1 accepted, 1 refused, 0 undecided.`,
    );
    expect(parseSpecCheckResultJson(run.outcome.value)).toEqual(run.outcome.value);
  });

  it('refuses a library for a declaration nothing uses, though its verdict passed', async () =>
  {
    await writeSpecBodiesFiles(fixture.outputFolderPath, SPEC_OPEN_GEOMETRY_BODIES);
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(fixture.outputFolderPath),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildTargetCompletedEvent('//app:app'),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    expect(run.outcome).toMatchObject({
      success: true,
      value: {
        packages: [
          {
            state: 'refused',
            refusal: {
              kind: 'assumption-open',
              assumptions: [{ kind: 'extern-item', name: 'geometry::claimed_area' }],
            },
          },
          { state: 'accepted' },
        ],
      },
    });
  });

  it.each([GLOBAL_BODIES_FILE_NAME, GEOMETRY_BODIES_FILE_NAME])(
    'leaves a library undecided when it cannot read %s, and exits with 3',
    async (bodiesFileName) =>
    {
      await rm(join(fixture.outputFolderPath, bodiesFileName));
      await writeSpecBuildEvents(fixture, [
        buildBodiesFilesEvent(fixture.outputFolderPath),
        buildTargetCompletedEvent('//geometry:geometry'),
        buildTargetCompletedEvent('//verdict/geometry:verdict'),
        buildTargetCompletedEvent('//app:app'),
      ]);

      const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

      if (!run.outcome.success)
      {
        throw new Error('The check failed.');
      }

      expect(checkCommand.exitStatus?.(run.outcome.value)).toBe(3);
      expect(checkCommand.text(run.outcome.value)).toBe(
        `geometry 1.0.0: undecided, bell check cannot read which declarations of it nothing proves
app 1.0.0: accepted
2 packages: 1 accepted, 0 refused, 1 undecided.`,
      );
      expect(parseSpecCheckResultJson(run.outcome.value)).toEqual(run.outcome.value);
    },
  );

  it('names the archives of the toolchain and of the proof kit when the tree stands in the store', async () =>
  {
    const proofKits = createProofKitStore(await createTemporaryFolder());
    const treeFolderPath = proofKits.getFolderPath(SPEC_LOCKED_TOOLCHAIN);
    const proofKitIntegrity = `sha256-${'B'.repeat(42)}A=`;

    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });
    await createSpecRattleTree(treeFolderPath);
    await mkdir(dirname(join(treeFolderPath, PROOF_KIT_INTEGRITY_RECORD_PATH)), { recursive: true });
    await writeFile(join(treeFolderPath, PROOF_KIT_INTEGRITY_RECORD_PATH), `${proofKitIntegrity}\n`);

    const run = await runSpecCheck({
      fixture: fixture,
      env: { PATH: fixture.bazelFolderPath, SPEC_BAZEL_VERSION: SPEC_BAZEL_VERSION, SPEC_BAZEL_EXIT_CODE: '0' },
      proofKits: proofKits,
    });

    expect(run.outcome).toMatchObject({
      success: true,
      value: {
        target: 'x86_64-linux',
        provenance: {
          checkRule: 2,
          toolchainIntegrity: SPEC_INTEGRITY,
          proofKitIntegrity: proofKitIntegrity,
          bellVersion: SPEC_BELL_VERSION,
        },
      },
    });
  });

  it('leaves every package undecided when the timeout stops Bazel before it wrote an event', async () =>
  {
    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { SPEC_BAZEL_SLEEP: '1' }),
      timeout: '1',
    });

    if (!run.outcome.success)
    {
      throw new Error('The check failed.');
    }

    expect(run.outcome.value.packages).toEqual([
      { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'undecided', cause: { kind: 'timed-out' } },
      {
        name: 'app',
        version: '1.0.0',
        state: 'undecided',
        cause: { kind: 'dependency-undecided', names: ['geometry'] },
      },
    ]);
    expect(checkCommand.exitStatus?.(run.outcome.value)).toBe(3);
    expect(checkCommand.text(run.outcome.value)).toBe(`geometry 1.0.0: undecided, the timeout stopped the build
app 1.0.0: undecided, its dependencies geometry are undecided
2 packages: 0 accepted, 0 refused, 2 undecided.`);
  }, 15_000);

  it('names how Bazel ended for a package it decided nothing of', async () =>
  {
    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '37' }) });

    if (!run.outcome.success)
    {
      throw new Error('The check failed.');
    }

    expect(checkCommand.text(run.outcome.value)).toBe(`geometry 1.0.0: undecided, Bazel exited with the code 37
app 1.0.0: undecided, its dependencies geometry are undecided
2 packages: 0 accepted, 0 refused, 2 undecided.`);
  });

  it('answers bazel-not-found when the PATH holds no bazel, and writes the workspace all the same', async () =>
  {
    const emptyFolderPath = await createTemporaryFolder();

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { PATH: emptyFolderPath }) });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'bazel-not-found' } });
    expect(run.events).toEqual([]);
    expect(await isPathPresent(join(planSpecCheck(fixture).workspaceFolderPath, 'MODULE.bazel'))).toBe(true);
  });

  it('answers bazel-probe-timed-out when the probe of the version outlasts the timeout, and runs no build', async () =>
  {
    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { SPEC_BAZEL_VERSION_SLEEP: '1' }),
      timeout: '1',
    });

    expect(run.outcome).toEqual({
      success: false,
      error: {
        code: 'bazel-probe-timed-out',
        message: '`bazel --version` printed no version within the timeout of 1 second.',
        fix: `Run \`bazel --version\` once in ${
          planSpecCheck(fixture).workspaceFolderPath
        }, so that Bazelisk downloads the Bazel the Rattle tree needs, or give --timeout more seconds, then run \`bell check\` again.`,
      },
    });
    expect(await isPathPresent(fixture.argumentsPath)).toBe(false);
  }, 15_000);

  it('builds with the absolute path of a RATTLE_HOME relative to the folder bell runs in', async () =>
  {
    const plan = planSpecCheck(fixture);
    const moduleFile = plan.files.find((file) => file.relativePath === 'MODULE.bazel');

    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { RATTLE_HOME: relative(fixture.projectFolderPath, fixture.rattleTreePath) }),
    });

    expect(run.outcome.success).toBe(true);
    expect(moduleFile?.text).toContain(`path = "${fixture.rattleTreePath}"`);
    expect(await readFile(join(plan.workspaceFolderPath, 'MODULE.bazel'), 'utf8')).toBe(moduleFile?.text);
  });

  it('answers bazel-version-mismatch when bazel prints another version than the .bazelversion of the tree', async () =>
  {
    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_VERSION: '8.4.2' }) });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'bazel-version-mismatch' } });
    expect(await isPathPresent(fixture.argumentsPath)).toBe(false);
  });

  it('answers rattle-tree-incomplete when RATTLE_HOME lacks the recorded results', async () =>
  {
    const incompleteTreePath = await createTemporaryFolder();

    await writeFile(join(incompleteTreePath, 'MODULE.bazel'), '');

    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { RATTLE_HOME: incompleteTreePath }),
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'rattle-tree-incomplete' } });
    expect(await isPathPresent(fixture.argumentsPath)).toBe(false);
  });

  it('answers proof-kit-not-installed when RATTLE_HOME is not set and the store holds no proof kit of the pin', async () =>
  {
    arrangeSpecInstalledProject({
      projectFolderPath: fixture.projectFolderPath,
      projectManifest: specPinnedAppManifest,
    });

    const run = await runSpecCheck({
      fixture: fixture,
      env: { PATH: fixture.bazelFolderPath, SPEC_BAZEL_VERSION: SPEC_BAZEL_VERSION },
      proofKits: createProofKitStore(await createTemporaryFolder()),
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'proof-kit-not-installed' } });
    expect(await isPathPresent(fixture.argumentsPath)).toBe(false);
  });

  it.each(['0', '-1', '1.5', 'abc', '2147484'])('refuses --timeout %s as invalid-request', async (timeout) =>
  {
    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}), timeout: timeout });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(await isPathPresent(join(fixture.projectFolderPath, '.rattlebell', 'check'))).toBe(false);
  });

  it('asks for the lockfile of the project with bell check as the command to run again', async () =>
  {
    await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    expect(loadInstalledLockfile).toHaveBeenCalledWith(fixture.projectFolderPath, 'bell check');
  });

  it('names no fault of the machine on the native route, whatever ended a step', async () =>
  {
    await writeSpecBuildEvents(fixture, [
      buildFailedActionEvent({
        label: '//geometry:geometry',
        mnemonic: 'RattleTheorem',
        spawnExitCode: 137,
        stderrPath: null,
      }),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    expect(run.outcome.success).toBe(true);
    expect(JSON.stringify(run.outcome)).not.toContain('hostFault');
  });
});

// The run of a fake docker: finds the program of the container and acts as it. Bazel is the fake of the fixture, whose
// probe of the version first prints SPEC_BAZEL_VERSION_STDERR; the reader prints a file whose path in the container
// lies under volumeFolderPath, a folder that stands for the volume. Each run writes the environment of the client.
const buildSpecContainerRunScript = (params: {
  fixture: SpecFixture;
  volumeFolderPath: string;
  environmentPath: string;
}): string =>
{
  return `env >> '${params.environmentPath}'
while [ "$1" != "--entrypoint" ]
do
  shift
done
program="$2"
shift 3
case "$program" in
  bazel)
    if [ "$1" = "--version" ] && [ -n "$SPEC_BAZEL_VERSION_STDERR" ]
    then
      echo "$SPEC_BAZEL_VERSION_STDERR" >&2
    fi
    exec '${params.fixture.bazelFolderPath}/bazel' "$@"
    ;;
  /bin/bash)
    [ -f '${params.volumeFolderPath}'"$7" ] || exit 1
    head -c "$6" '${params.volumeFolderPath}'"$7" | base64 | tr -d '\\n'
    ;;
  *)
    exit 127
    ;;
esac
`;
};

// Where the Bazel of the container names its outputs, which lie in the volume alone.
const CONTAINER_OUTPUT_FOLDER_PATH = '/var/tmp/home/.cache/bazel/spec-output-base/bin';

describe('checkCommand on a host that runs the compiler in a container', () =>
{
  let fixture: SpecFixture;
  let volumeFolderPath: string;
  let environmentPath: string;
  let dockerCallsPath: string;
  let dockerFolderPath: string;

  beforeEach(async () =>
  {
    fixture = await createSpecFixture();
    arrangeSpecInstalledProject({ projectFolderPath: fixture.projectFolderPath, projectManifest: specAppManifest });
    volumeFolderPath = await createTemporaryFolder();
    environmentPath = join(volumeFolderPath, 'environment');

    const docker = await createSpecDocker(buildSpecContainerRunScript({
      fixture: fixture,
      volumeFolderPath: volumeFolderPath,
      environmentPath: environmentPath,
    }));

    dockerCallsPath = docker.callsPath;
    dockerFolderPath = docker.folderPath;
    await writeSpecBodiesFiles(join(volumeFolderPath, CONTAINER_OUTPUT_FOLDER_PATH), SPEC_CLOSED_GEOMETRY_BODIES);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  const runSpecContainerCheck = (values: Record<string, string>): Promise<SpecCheckRun> =>
  {
    return runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { PATH: `${dockerFolderPath}:/usr/bin:/bin`, ...values }),
      host: SPEC_CONTAINER_HOST,
    });
  };

  const getSpecCheckResult = (run: SpecCheckRun): CheckResult =>
  {
    if (!run.outcome.success)
    {
      throw new Error(`The check failed: ${run.outcome.error.message}`);
    }

    return run.outcome.value;
  };

  it('accepts every package the Bazel of the container built, without a fault of the machine', async () =>
  {
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(CONTAINER_OUTPUT_FOLDER_PATH),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildTargetCompletedEvent('//app:app'),
    ]);

    const run = await runSpecContainerCheck({});
    const plan = planSpecCheck(fixture);

    expect(run.outcome).toEqual({
      success: true,
      value: {
        ...SPEC_CHECK_MADE_WITH,
        packages: [
          { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'accepted' },
          { name: 'app', version: '1.0.0', state: 'accepted' },
        ],
      },
    });
    expect(JSON.stringify(run.outcome)).not.toContain('hostFault');
    expect(run.events).toEqual([
      { kind: 'activity', label: 'Starting Bazel in Docker; the first run downloads its image', progress: null },
      { kind: 'activity', label: 'Checking 2 crates with Bazel', progress: null },
      { kind: 'compiler-output', stream: 'stdout', line: 'bazel says out' },
      { kind: 'compiler-output', stream: 'stderr', line: 'bazel says err' },
    ]);
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(`${plan.bazelCommand.slice(1).join('\n')}\n`);
  });

  it('refuses a package with the goal and the place of a stderr that lies in the volume alone', async () =>
  {
    const stderrPath = '/var/tmp/home/.cache/bazel/spec-output-base/stderr-7';
    const plan = planSpecCheck(fixture);

    await mkdir(join(volumeFolderPath, dirname(stderrPath)), { recursive: true });
    await writeFile(
      join(volumeFolderPath, stderrPath),
      `error: \`main\` has goals that proofs/ doesn't answer
 --> ${plan.workspaceFolderPath}/app/src/main.rt:3:5
    goal main_terminates
`,
    );
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(CONTAINER_OUTPUT_FOLDER_PATH),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleTheorem',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
    ]);

    const result = getSpecCheckResult(await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' }));

    expect(await isPathPresent(stderrPath)).toBe(false);
    expect(result).toEqual({
      ...SPEC_CHECK_MADE_WITH,
      packages: [
        { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'accepted' },
        {
          name: 'app',
          version: '1.0.0',
          state: 'refused',
          refusal: {
            kind: 'goal-failed',
            step: 'theorem',
            goal: 'main_terminates',
            place: { path: 'src/main.rt', line: 3, column: 5 },
          },
        },
      ],
    });
    expect(checkCommand.exitStatus?.(result)).toBe(2);
  });

  it.each([
    { signal: 'SIGILL', exitCode: 132, code: 'host-unsupported' },
    { signal: 'SIGKILL', exitCode: 137, code: 'docker-build-aborted' },
  ])('leaves a package undecided whose step $signal ended, and names the fault', async (testCase) =>
  {
    await writeSpecBuildEvents(fixture, [
      buildBodiesFilesEvent(CONTAINER_OUTPUT_FOLDER_PATH),
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//verdict/geometry:verdict'),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleTheorem',
        spawnExitCode: testCase.exitCode,
        stderrPath: null,
      }),
    ]);

    const result = getSpecCheckResult(await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' }));

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(['accepted', 'undecided']);
    expect(result.hostFault?.code).toBe(testCase.code);
    expect(checkCommand.exitStatus?.(result)).toBe(3);
    expect(parseSpecCheckResultJson(result)).toEqual(result);
  });

  it('names the fault of a step of the Rattle library, which belongs to no package', async () =>
  {
    await writeSpecBuildEvents(fixture, [
      buildFailedActionEvent({
        label: '@@rattle+//library/core:core',
        mnemonic: 'RattleTake',
        spawnExitCode: 132,
        stderrPath: null,
      }),
    ]);

    const result = getSpecCheckResult(await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' }));

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(['undecided', 'undecided']);
    expect(result.hostFault?.code).toBe('host-unsupported');
  });

  it('reads the stderr of a step of a package, and none of a step of the Rattle library', async () =>
  {
    const libraryStderrPath = '/var/tmp/home/.cache/bazel/spec-output-base/stderr-library';
    const packageStderrPath = '/var/tmp/home/.cache/bazel/spec-output-base/stderr-package';

    await writeSpecBuildEvents(fixture, [
      buildFailedActionEvent({
        label: '@@rattle+//library/core:core',
        mnemonic: 'RattleTake',
        spawnExitCode: 1,
        stderrPath: libraryStderrPath,
      }),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleObject',
        spawnExitCode: 1,
        stderrPath: packageStderrPath,
      }),
    ]);

    await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' });

    const calls = await readFile(dockerCallsPath, 'utf8');

    expect(calls).toContain(packageStderrPath);
    expect(calls).not.toContain(libraryStderrPath);
  });

  it.each([
    { exitCode: '137', message: 'In the container, a program of the build was killed.' },
    { exitCode: '33', message: 'In the container, Bazel ran out of memory.' },
    { exitCode: '37', message: 'In the container, Bazel ended abnormally.' },
  ])('leaves every package undecided when the run ends with $exitCode, and prints the fault last', async (testCase) =>
  {
    const result = getSpecCheckResult(await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: testCase.exitCode }));

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(['undecided', 'undecided']);
    expect(result.hostFault).toMatchObject({ code: 'docker-build-aborted', message: testCase.message });
    expect(checkCommand.exitStatus?.(result)).toBe(3);
    expect(parseSpecCheckResultJson(result)).toEqual(result);
    expect(checkCommand.text(result)).toBe(
      `geometry 1.0.0: undecided, Bazel exited with the code ${testCase.exitCode}
app 1.0.0: undecided, its dependencies geometry are undecided
2 packages: 0 accepted, 0 refused, 2 undecided.

${testCase.message}

Fix prompt for an agent:
${result.hostFault?.fix}`,
    );
  });

  it('answers bazel-version-mismatch with the stderr of the probe shown and the volume in the fix', async () =>
  {
    const run = await runSpecContainerCheck({
      SPEC_BAZEL_VERSION: '8.4.2',
      SPEC_BAZEL_VERSION_STDERR: 'could not download Bazel',
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'bazel-version-mismatch' } });
    expect(run.outcome.success ? null : run.outcome.error.fix).toContain('docker volume rm rattlebell-check-501');
    expect(run.events).toContainEqual({
      kind: 'compiler-output',
      stream: 'stderr',
      line: 'could not download Bazel',
    });
    expect(await isPathPresent(fixture.argumentsPath)).toBe(false);
  });

  it('answers docker-not-found when the PATH holds no docker', async () =>
  {
    const run = await runSpecContainerCheck({ PATH: fixture.bazelFolderPath });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'docker-not-found' } });
    expect(await isPathPresent(fixture.argumentsPath)).toBe(false);
  });

  it('answers host-unsupported on a machine without a route, and writes no workspace', async () =>
  {
    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, {}),
      host: SPEC_UNSUPPORTED_HOST,
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'host-unsupported' } });
    expect(await isPathPresent(join(fixture.projectFolderPath, '.rattlebell', 'check'))).toBe(false);
  });

  it('passes no variable of bell to docker, neither in its environment nor in its arguments', async () =>
  {
    const run = await runSpecContainerCheck({ RATTLEBELL_TOKEN: 'spec-secret' });
    const environment = await readFile(environmentPath, 'utf8');
    const calls = await readFile(dockerCallsPath, 'utf8');

    expect(run.outcome.success).toBe(true);
    expect(environment).toContain('SPEC_BAZEL_VERSION=');

    for (const text of [environment, calls])
    {
      expect(text).not.toContain('RATTLEBELL_');
      expect(text).not.toContain('spec-secret');
    }
  });
});
