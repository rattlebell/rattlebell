import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { CommandEvent } from '../command.ts';
import type { ProofKitFolders } from '../lib/toolchain-store.ts';
import type { CheckPlan } from '../resolve/check-plan.ts';

import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';

import { loadInstalledLockfile } from '../lib/lockfile.ts';
import { loadManifest, loadProject } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { createProofKitFolders } from '../lib/toolchain-store.ts';
import { planCheck } from '../resolve/check-plan.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { RATTLE_TREE_VERIFIED_BUILD_PATHS } from '../toolchain/rattle-tree.ts';
import { checkCommand } from './check.ts';

vi.mock('../lib/project.ts', () =>
{
  return { loadProject: vi.fn(), loadManifest: vi.fn() };
});

vi.mock('../lib/lockfile.ts', () =>
{
  return { loadInstalledLockfile: vi.fn() };
});

const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;
const SPEC_RATTLE = 'b'.repeat(40);
const SPEC_BAZEL_VERSION = '9.3.1';

const buildSpecManifest = (params: {
  name: string;
  root: string;
  dependencies: Record<string, unknown>;
}): Manifest =>
{
  return manifestSchema.parse({
    name: params.name,
    version: '1.0.0',
    description: 'A crate of the spec.',
    license: 'MIT',
    root: params.root,
    dependencies: params.dependencies,
  });
};

const rootManifest = buildSpecManifest({ name: 'app', root: 'src/main.rt', dependencies: { geometry: '^1.0.0' } });
const geometryManifest = buildSpecManifest({ name: 'geometry', root: 'src/lib.rt', dependencies: {} });
const pinnedRootManifest = manifestSchema.parse({ ...rootManifest, rattle: SPEC_RATTLE });

const lockfile: Lockfile = lockfileSchema.parse({
  formatVersion: 1,
  toolchain: { rattle: SPEC_RATTLE, target: 'x86_64-linux', integrity: SPEC_INTEGRITY },
  packages: {
    geometry: { source: 'registry', version: '1.0.0', integrity: SPEC_INTEGRITY, dependencies: [] },
  },
});

type SpecFixture = {
  projectFolderPath: string;
  geometryFolderPath: string;
  rattleTreePath: string;
  bazelFolderPath: string;
  argumentsPath: string;
  eventsPath: string;
};

// A fake of Bazel: --version prints the version of SPEC_BAZEL_VERSION; build writes the events of the fixture to the
// file its argument names, prints a line on each stream, and exits with SPEC_BAZEL_EXIT_CODE, or sleeps under
// SPEC_BAZEL_SLEEP.
const buildFakeBazelScript = (fixture: SpecFixture): string =>
{
  return `#!/bin/sh
if [ "$1" = "--version" ]
then
  echo "bazel $SPEC_BAZEL_VERSION"
  exit 0
fi
: > '${fixture.argumentsPath}'
for argument in "$@"
do
  printf '%s\\n' "$argument" >> '${fixture.argumentsPath}'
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
done < '${fixture.eventsPath}' > "$events_path"
echo 'bazel says out'
echo 'bazel says err' >&2
exit "$SPEC_BAZEL_EXIT_CODE"
`;
};

const createSpecRattleTree = async (): Promise<string> =>
{
  const rattleTreePath = await createTemporaryFolder();

  for (const treePath of RATTLE_TREE_VERIFIED_BUILD_PATHS)
  {
    const absolutePath = join(rattleTreePath, treePath.path);

    if (treePath.kind === 'folder')
    {
      await mkdir(absolutePath, { recursive: true });

      continue;
    }

    await mkdir(join(absolutePath, '..'), { recursive: true });
    await writeFile(absolutePath, treePath.path === '.bazelversion' ? `${SPEC_BAZEL_VERSION}\n` : '');

    if (treePath.kind === 'executable-file')
    {
      await chmod(absolutePath, 0o755);
    }
  }

  return rattleTreePath;
};

const createSpecFixture = async (): Promise<SpecFixture> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const bazelFolderPath = await createTemporaryFolder();
  const geometryFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');

  const fixture: SpecFixture = {
    projectFolderPath: projectFolderPath,
    geometryFolderPath: geometryFolderPath,
    rattleTreePath: await createSpecRattleTree(),
    bazelFolderPath: bazelFolderPath,
    argumentsPath: join(projectFolderPath, 'bazel-arguments'),
    eventsPath: join(projectFolderPath, 'bazel-events'),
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
  await writeFile(join(bazelFolderPath, 'bazel'), buildFakeBazelScript(fixture));
  await chmod(join(bazelFolderPath, 'bazel'), 0o755);

  return fixture;
};

const arrangeInstalledProject = (fixture: SpecFixture, projectManifest: Manifest = rootManifest): void =>
{
  vi.mocked(loadProject).mockResolvedValue({
    success: true,
    value: { folderPath: fixture.projectFolderPath, manifest: projectManifest },
  });
  vi.mocked(loadInstalledLockfile).mockResolvedValue({ success: true, value: lockfile });
  vi.mocked(loadManifest).mockImplementation((folderPath) =>
  {
    if (folderPath === fixture.geometryFolderPath)
    {
      return Promise.resolve({ success: true, value: geometryManifest });
    }

    return Promise.resolve({
      success: false,
      error: { code: 'manifest-not-found', message: `No manifest in ${folderPath}.`, fix: 'Run bell init.' },
    });
  });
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
  proofKits?: ProofKitFolders;
}): Promise<SpecCheckRun> =>
{
  const events: CommandEvent[] = [];
  const context = buildSpecCommandContextFromFetch({
    cwd: params.fixture.projectFolderPath,
    env: params.env,
    fetch: fetch,
    store: createPackageStore('/nowhere/store'),
    proofKits: params.proofKits ?? createProofKitFolders(await createTemporaryFolder()),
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
    lockfile: lockfile,
    rootManifest: rootManifest,
    crateManifests: { [geometryManifest.name]: geometryManifest },
    projectFolderPath: fixture.projectFolderPath,
    rattleTreePath: fixture.rattleTreePath,
    bazelVersionText: `${SPEC_BAZEL_VERSION}\n`,
  });

  if (!plan.success)
  {
    throw new Error('The spec plan failed.');
  }

  return plan.value;
};

const writeSpecBuildEvents = async (fixture: SpecFixture, events: unknown[]): Promise<void> =>
{
  await writeFile(fixture.eventsPath, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
};

const buildTargetCompletedEvent = (label: string): unknown =>
{
  return { id: { targetCompleted: { label: label } }, completed: { success: true } };
};

const buildFailedActionEvent = (params: {
  label: string;
  mnemonic: string;
  stderrPath: string;
}): unknown =>
{
  return {
    id: { actionCompleted: { label: params.label } },
    action: {
      type: params.mnemonic,
      exitCode: 1,
      stderr: { uri: pathToFileURL(params.stderrPath).href },
      failureDetail: { spawn: { code: 'NON_ZERO_EXIT', spawnExitCode: 1 } },
    },
  };
};

const SPEC_GEOMETRY_VERSION = '1.0.0';

describe('checkCommand', () =>
{
  let fixture: SpecFixture;

  beforeEach(async () =>
  {
    fixture = await createSpecFixture();
    arrangeInstalledProject(fixture);
  });

  afterEach(() =>
  {
    vi.restoreAllMocks();
  });

  it('accepts every package Bazel built, writes the workspace of the plan, and passes on each line of Bazel', async () =>
  {
    await writeSpecBuildEvents(fixture, [
      buildTargetCompletedEvent('//geometry:geometry'),
      buildTargetCompletedEvent('//app:app'),
    ]);

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, {}) });
    const plan = planSpecCheck(fixture);

    expect(run.outcome).toEqual({
      success: true,
      value: {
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

    // The form of the diagnostic is assumed: no readable source shows how Rattle prints a failed goal.
    await writeFile(
      stderrPath,
      `error: goal \`main_terminates\` failed
 --> ${plan.workspaceFolderPath}/app/src/main.rt:3:5
`,
    );
    await writeSpecBuildEvents(fixture, [
      buildTargetCompletedEvent('//geometry:geometry'),
      buildFailedActionEvent({ label: '//app:app', mnemonic: 'RattleTheorem', stderrPath: stderrPath }),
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
  });

  it('leaves a package undecided whose compiling step failed, with the diagnostic, and exits with 3', async () =>
  {
    const stderrPath = join(fixture.projectFolderPath, 'object-stderr');

    await writeFile(stderrPath, 'the linker gave up\n');
    await writeSpecBuildEvents(fixture, [
      buildTargetCompletedEvent('//geometry:geometry'),
      buildFailedActionEvent({ label: '//app:app', mnemonic: 'RattleObject', stderrPath: stderrPath }),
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

  it('answers bazel-not-found when the PATH holds no bazel, and writes the workspace all the same', async () =>
  {
    const emptyFolderPath = await createTemporaryFolder();

    const run = await runSpecCheck({ fixture: fixture, env: buildSpecEnv(fixture, { PATH: emptyFolderPath }) });

    expect(run.outcome).toMatchObject({ success: false, error: { code: 'bazel-not-found' } });
    expect(run.events).toEqual([]);
    expect(await isPathPresent(join(planSpecCheck(fixture).workspaceFolderPath, 'MODULE.bazel'))).toBe(true);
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
    arrangeInstalledProject(fixture, pinnedRootManifest);

    const run = await runSpecCheck({
      fixture: fixture,
      env: { PATH: fixture.bazelFolderPath, SPEC_BAZEL_VERSION: SPEC_BAZEL_VERSION },
      proofKits: createProofKitFolders(await createTemporaryFolder()),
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
});
