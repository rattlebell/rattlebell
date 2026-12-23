import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CheckCommandResult } from '@rattlebell/contract/command-json';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';
import type { CheckPlan } from '../resolve/check-plan.ts';
import type { CheckResult } from './check.ts';

import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { checkCommandResultSchema } from '@rattlebell/contract/command-json';

import { loadInstalledProjectFiles } from '../lib/project-files.ts';
import { createPackageStore } from '../lib/store.ts';
import { createProofKitStore, PROOF_KIT_INTEGRITY_RECORD_PATH } from '../lib/toolchain-store.ts';
import { buildSpecBodiesFile, buildSpecItemParts, globalBodies } from '../resolve/bodies-file.fixtures.ts';
import { planCheck } from '../resolve/check-plan.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecCommandContextFromFetch,
  listSpecNoticeTexts,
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
  return { loadManifest: vi.fn() };
});

vi.mock('../lib/project-files.ts', () =>
{
  return { loadInstalledProjectFiles: vi.fn() };
});

type SpecFixture = {
  projectFolderPath: string;
  geometryFolderPath: string;
  rattleTreePath: string;
  bazelFolderPath: string;
  argumentsPath: string;
  eventsPath: string;
  // The arguments of the plain build, missing until one runs.
  plainArgumentsPath: string;
  // The events of the plain build; while missing, it writes those of eventsPath.
  plainEventsPath: string;
  // The profile each build writes; while missing, none.
  profilePath: string;
  // Where Bazel names its outputs on the native route.
  outputFolderPath: string;
};

type SpecBazelPaths = Pick<
  SpecFixture,
  'argumentsPath' | 'eventsPath' | 'plainArgumentsPath' | 'plainEventsPath' | 'profilePath'
>;

// A fake of Bazel. The plain build is known by --lockfile_mode=off, which the sparing one never carries. Under
// SPEC_BAZEL_VANISH the first build deletes the program, so the second one cannot start.
const buildFakeBazelScript = (params: SpecBazelPaths): string =>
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
copy_lines()
{
  while IFS= read -r line
  do
    printf '%s\\n' "$line"
  done < "$1" > "$2"
}
arguments_path='${params.argumentsPath}'
events_source='${params.eventsPath}'
exit_code="$SPEC_BAZEL_EXIT_CODE"
sleeps="$SPEC_BAZEL_SLEEP"
tampers="$SPEC_BAZEL_TAMPER"
for argument in "$@"
do
  case "$argument" in
    --build_event_json_file=*) events_path="\${argument#--build_event_json_file=}" ;;
    --profile=*) profile_path="\${argument#--profile=}" ;;
    --lockfile_mode=off)
      arguments_path='${params.plainArgumentsPath}'
      if [ -f '${params.plainEventsPath}' ]
      then
        events_source='${params.plainEventsPath}'
      fi
      exit_code="\${SPEC_BAZEL_PLAIN_EXIT_CODE:-$SPEC_BAZEL_EXIT_CODE}"
      sleeps="\${SPEC_BAZEL_PLAIN_SLEEP:-$SPEC_BAZEL_SLEEP}"
      tampers=''
      ;;
  esac
done
printf '%s\\n' "$@" > "$arguments_path"
if [ -n "$tampers" ]
then
  echo tampered > MODULE.bazel
  echo tampered > geometry/src/added.rt
  echo tampered > .bazelrc
fi
if [ -n "$SPEC_BAZEL_VANISH" ]
then
  /bin/rm "$0"
fi
if [ -n "$sleeps" ]
then
  exec /bin/sleep 30
fi
copy_lines "$events_source" "$events_path"
if [ -f '${params.profilePath}' ]
then
  copy_lines '${params.profilePath}' "$profile_path"
fi
echo 'bazel says out'
echo 'bazel says err' >&2
exit "$exit_code"
`;
};

const createSpecFixture = async (): Promise<SpecFixture> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const rattleTreePath = await createTemporaryFolder();
  const geometryFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');
  const bazelPaths: SpecBazelPaths = {
    argumentsPath: join(projectFolderPath, 'bazel-arguments'),
    eventsPath: join(projectFolderPath, 'bazel-events'),
    plainArgumentsPath: join(projectFolderPath, 'bazel-plain-arguments'),
    plainEventsPath: join(projectFolderPath, 'bazel-plain-events'),
    profilePath: join(projectFolderPath, 'bazel-profile'),
  };

  await createSpecRattleTree(rattleTreePath);

  const fixture: SpecFixture = {
    projectFolderPath: projectFolderPath,
    geometryFolderPath: geometryFolderPath,
    rattleTreePath: rattleTreePath,
    bazelFolderPath: await createSpecProgram('bazel', buildFakeBazelScript(bazelPaths)),
    ...bazelPaths,
    outputFolderPath: join(projectFolderPath, 'bazel-output'),
  };

  await writeFolderFiles(projectFolderPath, { 'src/main.rt': 'fn main() {}\n' });
  await writeFolderFiles(geometryFolderPath, {
    'src/lib.rt': 'pub fn area() {}\n',
    'proofs/area.antt': 'theorem area\n',
    'BUILD.bazel': 'genrule(name = "steal")\n',
    'README.md': 'Geometry.\n',
  });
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
  now?: () => Date;
}): Promise<SpecCheckRun> =>
{
  const events: CommandEvent[] = [];
  const contextParams: Parameters<typeof buildSpecCommandContextFromFetch>[0] = {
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
  };

  if (params.now !== undefined)
  {
    contextParams.now = params.now;
  }

  const outcome = await checkCommand.run(
    { options: { timeout: params.timeout ?? null }, positionals: [] },
    buildSpecCommandContextFromFetch(contextParams),
  );

  return { outcome: outcome, events: events };
};

// The clock of a check whose first build takes all but one second of a timeout of 600 seconds.
const buildSpecSlowFirstBuildClock = (): () => Date =>
{
  const startedAtMs = Date.parse('2026-01-01T00:00:00.000Z');
  const times = [new Date(startedAtMs)];

  return () =>
  {
    return times.shift() ?? new Date(startedAtMs + 599_000);
  };
};

const planSpecCheck = (fixture: SpecFixture): CheckPlan =>
{
  return getSpecValue(planCheck({
    lockfile: specAppLockfile,
    rootManifest: specAppManifest,
    crateManifests: { [specGeometryManifest.name]: specGeometryManifest },
    projectFolderPath: fixture.projectFolderPath,
    rattleTreePath: fixture.rattleTreePath,
    x86ModelPath: null,
    bazelVersionText: `${SPEC_BAZEL_VERSION}\n`,
    treeDownloads: null,
  }));
};

// The result as the --json output of bell check carries it, read back as a program reads it.
const parseSpecCheckResultJson = (result: CheckResult): CheckCommandResult =>
{
  return checkCommandResultSchema.parse(JSON.parse(JSON.stringify(result)));
};

const writeSpecBuildEvents = async (eventsPath: string, events: unknown[]): Promise<void> =>
{
  await writeFile(eventsPath, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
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

const specClosedGeometryBodies = buildSpecBodiesFile('geometry', []);
const specOpenGeometryBodies = buildSpecBodiesFile('geometry', buildSpecItemParts('geometry::extern-claimed_area'));

// Writes the bodies files Bazel names below outputFolderPath.
const writeSpecBodiesFiles = async (outputFolderPath: string, geometryBodies: Uint8Array): Promise<void> =>
{
  const bodiesFiles = [
    { name: GLOBAL_BODIES_FILE_NAME, bodies: globalBodies },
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

// The events of a run that built geometry and its verdict program.
const buildAcceptedGeometryEvents = (outputFolderPath: string): unknown[] =>
{
  return [
    buildBodiesFilesEvent(outputFolderPath),
    buildTargetCompletedEvent('//geometry:geometry'),
    buildTargetCompletedEvent('//verdict/geometry:verdict'),
  ];
};

// The events of a run that decided every crate, geometry and app accepted.
const buildAcceptedProjectEvents = (outputFolderPath: string): unknown[] =>
{
  return [...buildAcceptedGeometryEvents(outputFolderPath), buildTargetCompletedEvent('//app:app')];
};

// What every result of bell check says it was made with, under RATTLE_HOME.
const specCheckMadeWith = {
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
    await writeSpecBodiesFiles(fixture.outputFolderPath, specClosedGeometryBodies);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  it('accepts every package Bazel built, writes the workspace of the plan, and passes on each line of Bazel', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });
    const plan = planSpecCheck(fixture);

    expect(run.outcome).toEqual({
      success: true,
      value: {
        ...specCheckMadeWith,
        packages: [
          { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'accepted' },
          { name: 'app', version: '1.0.0', state: 'accepted' },
        ],
      },
    });

    const result = getSpecValue(run.outcome);

    expect(checkCommand.exitStatus?.(result)).toBe(0);
    expect(checkCommand.text(result)).toBe(`geometry 1.0.0: accepted
app 1.0.0: accepted
2 packages: 2 accepted, 0 refused, 0 undecided.`);
    expect(run.events).toEqual([
      { kind: 'activity', label: 'Checking 2 crates with Bazel', progress: null },
      { kind: 'compiler-output', stream: 'stdout', line: 'bazel says out' },
      { kind: 'compiler-output', stream: 'stderr', line: 'bazel says err' },
    ]);
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(`${plan.bazelCommands.sparing.slice(1).join('\n')}\n`);
    expect(await isPathPresent(fixture.plainArgumentsPath)).toBe(false);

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
    await writeSpecBuildEvents(fixture.eventsPath, [
      ...buildAcceptedGeometryEvents(fixture.outputFolderPath),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleTheorem',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    const result = getSpecValue(run.outcome);

    expect(result.packages).toEqual([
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
    expect(checkCommand.exitStatus?.(result)).toBe(2);
    expect(checkCommand.text(result)).toBe(`geometry 1.0.0: accepted
app 1.0.0: refused in the theorem step, goal main_terminates at src/main.rt:3:5
2 packages: 1 accepted, 1 refused, 0 undecided.`);
    expect(parseSpecCheckResultJson(result)).toEqual(result);
  });

  it('leaves a package undecided whose compiling step failed, with the diagnostic, and exits with 3', async () =>
  {
    const stderrPath = join(fixture.projectFolderPath, 'object-stderr');

    await writeFile(stderrPath, 'the linker gave up\n');
    await writeSpecBuildEvents(fixture.eventsPath, [
      ...buildAcceptedGeometryEvents(fixture.outputFolderPath),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleObject',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    const result = getSpecValue(run.outcome);

    expect(result.packages[1]).toEqual({
      name: 'app',
      version: '1.0.0',
      state: 'undecided',
      cause: { kind: 'step-failed', mnemonic: 'RattleObject', diagnostic: 'the linker gave up\n' },
    });
    expect(checkCommand.exitStatus?.(result)).toBe(3);
    expect(checkCommand.text(result)).toBe(`geometry 1.0.0: accepted
app 1.0.0: undecided, the step RattleObject failed
2 packages: 1 accepted, 0 refused, 1 undecided.`);
    expect(parseSpecCheckResultJson(result)).toEqual(result);
  });

  it('refuses a library for what its verdict and its bodies file name, and accepts the crate above it by its own verdict', async () =>
  {
    const stderrPath = join(fixture.projectFolderPath, 'verdict-stderr');

    await writeSpecBodiesFiles(fixture.outputFolderPath, specOpenGeometryBodies);
    await writeFile(
      stderrPath,
      `error: the program needs \`geometry::now\`, which is foreign or which its crate's theorem leaves out

    \`geometry\` uses it, and isn't sliced, so all of it counts

found 1 error
`,
    );
    await writeSpecBuildEvents(fixture.eventsPath, [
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

    const result = getSpecValue(run.outcome);

    expect(result.packages).toEqual([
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
    expect(checkCommand.exitStatus?.(result)).toBe(2);
    expect(checkCommand.text(result)).toBe(
      `geometry 1.0.0: refused, since nothing proves geometry::now (a foreign function), geometry::claimed_area (an extern "Rattle" declaration)
app 1.0.0: accepted
2 packages: 1 accepted, 1 refused, 0 undecided.`,
    );
    expect(parseSpecCheckResultJson(result)).toEqual(result);
  });

  it('refuses a library for a declaration nothing uses, though its verdict passed', async () =>
  {
    await writeSpecBodiesFiles(fixture.outputFolderPath, specOpenGeometryBodies);
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));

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
      await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));

      const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

      const result = getSpecValue(run.outcome);

      expect(checkCommand.exitStatus?.(result)).toBe(3);
      expect(checkCommand.text(result)).toBe(
        `geometry 1.0.0: undecided, bell check cannot read which declarations of it nothing proves
app 1.0.0: accepted
2 packages: 1 accepted, 0 refused, 1 undecided.`,
      );
      expect(parseSpecCheckResultJson(result)).toEqual(result);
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

    const result = getSpecValue(run.outcome);

    expect(result.packages).toEqual([
      { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'undecided', cause: { kind: 'timed-out' } },
      {
        name: 'app',
        version: '1.0.0',
        state: 'undecided',
        cause: { kind: 'dependency-undecided', names: ['geometry'] },
      },
    ]);
    expect(checkCommand.exitStatus?.(result)).toBe(3);
    expect(checkCommand.text(result)).toBe(`geometry 1.0.0: undecided, the timeout stopped the build
app 1.0.0: undecided, its dependencies geometry are undecided
2 packages: 0 accepted, 0 refused, 2 undecided.`);
  }, 15_000);

  it('names how Bazel ended for a package it decided nothing of', async () =>
  {
    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '37' }) });

    const result = getSpecValue(run.outcome);

    expect(checkCommand.text(result)).toBe(`geometry 1.0.0: undecided, Bazel exited with the code 37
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

  it('asks for the project files with bell check as the command to run again', async () =>
  {
    await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    expect(loadInstalledProjectFiles).toHaveBeenCalledWith(fixture.projectFolderPath, 'bell check');
  });

  it('names no fault of the machine on the native route, whatever ended a step', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, [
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

  // The fake of Bazel copies whole lines alone.
  const writeSpecProfile = async (text: string): Promise<void> =>
  {
    await writeFile(fixture.profilePath, `${text}\n`);
  };

  const specProfileText = JSON.stringify({
    otherData: {},
    traceEvents: [
      { cat: 'build phase marker', name: 'Launch Blaze', ph: 'X', ts: -1_000_000, dur: 1_000_000 },
      { cat: 'action processing', name: 'action', ph: 'X', ts: 2_000_000, dur: 3_000_000 },
    ],
  });
  const SPEC_PROFILE_SENTENCE =
    'Bazel took 6.0 s: 1.0 s to start, 0.0 s for fetches, 2.0 s for the analysis, 3.0 s for the actions.';

  it('builds once and reports how long Bazel took when the sparing build decides every crate', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));
    await writeSpecProfile(specProfileText);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    expect(run.events.at(-1)).toEqual({ kind: 'notice', text: SPEC_PROFILE_SENTENCE });
    expect(listSpecNoticeTexts(run.events)).toHaveLength(1);
    expect(await isPathPresent(fixture.plainArgumentsPath)).toBe(false);
  });

  it('reports nothing of a profile it cannot read, nor of one an earlier run left', async () =>
  {
    const plan = planSpecCheck(fixture);

    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));
    await mkdir(dirname(plan.profilePath), { recursive: true });
    await writeFile(plan.profilePath, specProfileText);

    const runWithoutProfile = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    await writeSpecProfile(specProfileText.slice(0, -9));

    const runWithCutProfile = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    expect(listSpecNoticeTexts([...runWithoutProfile.events, ...runWithCutProfile.events])).toEqual([]);
    expect(runWithCutProfile.outcome).toEqual(runWithoutProfile.outcome);
    expect(runWithCutProfile.outcome.success).toBe(true);
  });

  it.each<{ title: string; exitCode: string; events: unknown[]; }>([
    { title: 'exits with 48 and no event', exitCode: '48', events: [] },
    { title: 'exits with 37 and no event', exitCode: '37', events: [] },
    {
      title: 'fails in the stand-in of the prover alone',
      exitCode: '1',
      events: [
        buildFailedActionEvent({
          label: '@@rattle++antt_src+antt_src//:antt',
          mnemonic: 'Genrule',
          spawnExitCode: 1,
          stderrPath: null,
        }),
      ],
    },
  ])('runs the plain build in a workspace written anew when the sparing one $title', async (testCase) =>
  {
    const plan = planSpecCheck(fixture);

    await writeSpecBuildEvents(fixture.eventsPath, testCase.events);
    await writeSpecBuildEvents(fixture.plainEventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));
    await writeSpecProfile(specProfileText);

    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, {
        SPEC_BAZEL_EXIT_CODE: testCase.exitCode,
        SPEC_BAZEL_PLAIN_EXIT_CODE: '0',
        SPEC_BAZEL_TAMPER: '1',
      }),
    });
    const result = getSpecValue(run.outcome);

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(['accepted', 'accepted']);
    expect(listSpecNoticeTexts(run.events)).toEqual([
      SPEC_PROFILE_SENTENCE,
      `Bazel exited with the code ${testCase.exitCode} before it decided every crate, so bell check builds once more without sparing downloads.`,
      SPEC_PROFILE_SENTENCE,
    ]);
    expect(await readFile(fixture.plainArgumentsPath, 'utf8')).toBe(
      `${plan.bazelCommands.plain.slice(1).join('\n')}\n`,
    );

    for (const file of plan.files)
    {
      expect(await readFile(join(plan.workspaceFolderPath, file.relativePath), 'utf8')).toBe(file.text);
    }

    expect(await isPathPresent(join(plan.workspaceFolderPath, '.bazelrc'))).toBe(false);
    expect(await isPathPresent(join(plan.workspaceFolderPath, 'geometry', 'src', 'added.rt'))).toBe(false);
  });

  it.each<{ title: string; values: Record<string, string>; notice: string; }>([
    {
      title: 'exits with 32 and no event',
      values: { SPEC_BAZEL_PLAIN_EXIT_CODE: '32' },
      notice:
        'The second build exited with the code 32 and decided fewer packages, so the results of the first one stand.',
    },
    {
      title: 'runs into the timeout',
      values: { SPEC_BAZEL_PLAIN_SLEEP: '1' },
      notice:
        'The second build was stopped by its timeout and decided fewer packages, so the results of the first one stand.',
    },
    {
      title: 'cannot start',
      values: { SPEC_BAZEL_VANISH: '1' },
      notice:
        'The second build ended with an error, so the results of the first one stand: bell check could not start `bazel` from the PATH: the system answered ENOENT.',
    },
  ])('keeps the results of the sparing build when the plain one $title', async (testCase) =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedGeometryEvents(fixture.outputFolderPath));
    await writeSpecBuildEvents(fixture.plainEventsPath, []);

    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1', ...testCase.values }),
      timeout: '600',
      now: buildSpecSlowFirstBuildClock(),
    });

    expect(getSpecValue(run.outcome).packages).toEqual([
      { name: 'geometry', version: SPEC_GEOMETRY_VERSION, state: 'accepted' },
      {
        name: 'app',
        version: '1.0.0',
        state: 'undecided',
        cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } },
      },
    ]);
    expect(listSpecNoticeTexts(run.events).at(-1)).toBe(testCase.notice);
  }, 15_000);

  it('answers the error of the second build when the first one decided nothing', async () =>
  {
    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '48', SPEC_BAZEL_VANISH: '1' }),
    });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'bazel-not-found' } });
    expect(listSpecNoticeTexts(run.events)).toHaveLength(1);
  });

  it('answers the plain build when it decides as many packages as the sparing one', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedGeometryEvents(fixture.outputFolderPath));

    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1', SPEC_BAZEL_PLAIN_EXIT_CODE: '36' }),
    });

    expect(getSpecValue(run.outcome).packages).toMatchObject([
      { state: 'accepted' },
      { state: 'undecided', cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 36 } } },
    ]);
    expect(listSpecNoticeTexts(run.events)).toHaveLength(1);
  });

  it('runs no second build for a refused library, whose verdict Bazel never built', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, [
      buildFailedActionEvent({
        label: '//geometry:geometry',
        mnemonic: 'RattleTheorem',
        spawnExitCode: 1,
        stderrPath: null,
      }),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '1' }) });

    expect(run.outcome.success).toBe(true);
    expect(listSpecNoticeTexts(run.events)).toEqual([]);
    expect(await isPathPresent(fixture.plainArgumentsPath)).toBe(false);
  });

  it.each<{ title: string; values: Record<string, string>; timeout: string; }>([
    { title: 'a timeout', values: { SPEC_BAZEL_SLEEP: '1' }, timeout: '1' },
    { title: 'the interrupt code 8', values: { SPEC_BAZEL_EXIT_CODE: '8' }, timeout: '600' },
    { title: 'the code 137 of a kill', values: { SPEC_BAZEL_EXIT_CODE: '137' }, timeout: '600' },
  ])('runs no second build after $title', async (testCase) =>
  {
    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, testCase.values),
      timeout: testCase.timeout,
    });

    expect(getSpecValue(run.outcome).packages[0]?.state).toBe('undecided');
    expect(await isPathPresent(fixture.argumentsPath)).toBe(true);
    expect(await isPathPresent(fixture.plainArgumentsPath)).toBe(false);
  }, 15_000);

  it('gives the second build what the first left of the timeout', async () =>
  {
    const run = await runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { SPEC_BAZEL_EXIT_CODE: '48', SPEC_BAZEL_PLAIN_SLEEP: '1' }),
      timeout: '600',
      now: buildSpecSlowFirstBuildClock(),
    });

    expect(await isPathPresent(fixture.plainArgumentsPath)).toBe(true);
    expect(getSpecValue(run.outcome).packages[0]).toMatchObject({
      state: 'undecided',
      cause: { kind: 'timed-out' },
    });
  }, 15_000);

  it('builds with the downloads of a tree that carries offline/, whose lockfile is read-only', async () =>
  {
    await writeFolderFiles(fixture.rattleTreePath, {
      'offline/MODULE.bazel.lock': '{"offline":true}\n',
      'offline/repository-cache/entry': '',
    });
    await chmod(join(fixture.rattleTreePath, 'offline', 'MODULE.bazel.lock'), 0o444);
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));

    // The second run writes over the workspace of the first.
    await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });
    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    const bazelArguments = (await readFile(fixture.argumentsPath, 'utf8')).split('\n');

    expect(run.outcome.success).toBe(true);
    expect(bazelArguments).toEqual(expect.arrayContaining([
      '--lockfile_mode=error',
      `--repository_cache=${join(fixture.rattleTreePath, 'offline', 'repository-cache')}`,
      '--repository_disable_download',
      '--repo_contents_cache=',
    ]));
    expect(await readFile(join(planSpecCheck(fixture).workspaceFolderPath, 'MODULE.bazel.lock'), 'utf8')).toBe(
      '{"offline":true}\n',
    );
  });

  it('builds with the own lockfile of a tree that carries half of offline/', async () =>
  {
    await writeFolderFiles(fixture.rattleTreePath, {
      'offline/MODULE.bazel.lock': '{"offline":true}\n',
      'MODULE.bazel.lock': '{"own":true}\n',
    });
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(fixture.outputFolderPath));

    const plan = planSpecCheck(fixture);
    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });

    expect(run.outcome.success).toBe(true);
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(`${plan.bazelCommands.sparing.slice(1).join('\n')}\n`);
    expect(await readFile(join(plan.workspaceFolderPath, 'MODULE.bazel.lock'), 'utf8')).toBe('{"own":true}\n');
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
    await writeSpecBodiesFiles(join(volumeFolderPath, CONTAINER_OUTPUT_FOLDER_PATH), specClosedGeometryBodies);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  const runSpecContainerCheck = (
    values: Record<string, string>,
    timing: { timeout?: string; now?: () => Date; } = {},
  ): Promise<SpecCheckRun> =>
  {
    return runSpecCheck({
      fixture: fixture,
      env: buildSpecEnv(fixture, { PATH: `${dockerFolderPath}:/usr/bin:/bin`, ...values }),
      host: SPEC_CONTAINER_HOST,
      ...timing,
    });
  };

  it('accepts every package the Bazel of the container built, without a fault of the machine', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedProjectEvents(CONTAINER_OUTPUT_FOLDER_PATH));

    const run = await runSpecContainerCheck({});
    const plan = planSpecCheck(fixture);

    expect(run.outcome).toEqual({
      success: true,
      value: {
        ...specCheckMadeWith,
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
    expect(await readFile(fixture.argumentsPath, 'utf8')).toBe(`${plan.bazelCommands.sparing.slice(1).join('\n')}\n`);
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
    await writeSpecBuildEvents(fixture.eventsPath, [
      ...buildAcceptedGeometryEvents(CONTAINER_OUTPUT_FOLDER_PATH),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleTheorem',
        spawnExitCode: 1,
        stderrPath: stderrPath,
      }),
    ]);

    const run = await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' });
    const result = getSpecValue(run.outcome);

    expect(await isPathPresent(stderrPath)).toBe(false);
    expect(result).toEqual({
      ...specCheckMadeWith,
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
    await writeSpecBuildEvents(fixture.eventsPath, [
      ...buildAcceptedGeometryEvents(CONTAINER_OUTPUT_FOLDER_PATH),
      buildFailedActionEvent({
        label: '//app:app',
        mnemonic: 'RattleTheorem',
        spawnExitCode: testCase.exitCode,
        stderrPath: null,
      }),
    ]);

    const run = await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' });
    const result = getSpecValue(run.outcome);

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(['accepted', 'undecided']);
    expect(result.hostFault?.code).toBe(testCase.code);
    expect(checkCommand.exitStatus?.(result)).toBe(3);
    expect(parseSpecCheckResultJson(result)).toEqual(result);
  });

  it('names the fault of a step of the Rattle library, which belongs to no package', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, [
      buildFailedActionEvent({
        label: '@@rattle+//library/core:core',
        mnemonic: 'RattleTake',
        spawnExitCode: 132,
        stderrPath: null,
      }),
    ]);

    const run = await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1' });
    const result = getSpecValue(run.outcome);

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(['undecided', 'undecided']);
    expect(result.hostFault?.code).toBe('host-unsupported');
  });

  it('reads the stderr of a step of a package, and none of a step of the Rattle library', async () =>
  {
    const libraryStderrPath = '/var/tmp/home/.cache/bazel/spec-output-base/stderr-library';
    const packageStderrPath = '/var/tmp/home/.cache/bazel/spec-output-base/stderr-package';

    await writeSpecBuildEvents(fixture.eventsPath, [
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
    const run = await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: testCase.exitCode });
    const result = getSpecValue(run.outcome);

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

  it('names the fault that killed the plain build when the results of the sparing one stand', async () =>
  {
    await writeSpecBuildEvents(fixture.eventsPath, buildAcceptedGeometryEvents(CONTAINER_OUTPUT_FOLDER_PATH));
    await writeSpecBuildEvents(fixture.plainEventsPath, []);

    const run = await runSpecContainerCheck({ SPEC_BAZEL_EXIT_CODE: '1', SPEC_BAZEL_PLAIN_EXIT_CODE: '137' });
    const result = getSpecValue(run.outcome);

    expect(result.packages).toMatchObject([
      { state: 'accepted' },
      { state: 'undecided', cause: { kind: 'bazel-ended', end: { kind: 'exited', exitCode: 1 } } },
    ]);
    expect(result.hostFault?.code).toBe('docker-build-aborted');
  });

  it('names the fault that ended the sparing build when the timeout stops the plain one', async () =>
  {
    const run = await runSpecContainerCheck(
      { SPEC_BAZEL_EXIT_CODE: '33', SPEC_BAZEL_PLAIN_SLEEP: '1' },
      { timeout: '600', now: buildSpecSlowFirstBuildClock() },
    );
    const result = getSpecValue(run.outcome);

    expect(result.packages[0]).toMatchObject({ state: 'undecided', cause: { kind: 'timed-out' } });
    expect(result.hostFault).toMatchObject({
      code: 'docker-build-aborted',
      message: 'In the container, Bazel ran out of memory.',
    });
  }, 15_000);

  it.each<{ title: string; exitCode: string; events: unknown[]; states: string[]; }>([
    {
      title: 'decides every crate',
      exitCode: '0',
      events: buildAcceptedProjectEvents(CONTAINER_OUTPUT_FOLDER_PATH),
      states: ['accepted', 'accepted'],
    },
    {
      title: 'gives each package a reason of its own',
      exitCode: '1',
      events: [
        buildFailedActionEvent({
          label: '//geometry:geometry',
          mnemonic: 'RattleObject',
          spawnExitCode: 1,
          stderrPath: null,
        }),
      ],
      states: ['undecided', 'undecided'],
    },
  ])('names no fault of the sparing build when the plain one $title', async (testCase) =>
  {
    await writeSpecBuildEvents(fixture.plainEventsPath, testCase.events);

    const run = await runSpecContainerCheck({
      SPEC_BAZEL_EXIT_CODE: '33',
      SPEC_BAZEL_PLAIN_EXIT_CODE: testCase.exitCode,
    });
    const result = getSpecValue(run.outcome);

    expect(result.packages.map((checkedPackage) => checkedPackage.state)).toEqual(testCase.states);
    expect(result).not.toHaveProperty('hostFault');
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
