import { describe, expect, it } from 'vitest';

import type { Manifest } from '@rattlebell/contract/manifest';
import type { VerifiedBuildCommandText } from '../toolchain/host.ts';
import type { TreeDownloads } from '../toolchain/rattle-tree.ts';

import { lockfileSchema } from '@rattlebell/contract/lockfile';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecCrateManifest,
  buildSpecCrateManifestRecord,
  buildSpecRegistryEntry,
} from '../testing/project-crates.ts';
import { buildBazelCommands, isCrateSourceFolderPath, isCrateSourcePath, planWorkspace } from './workspace-plan.ts';

const SPEC_PROJECT_FOLDER_PATH = '/work/app';
const SPEC_RATTLE_TREE_PATH = '/opt/rattle';
const SPEC_BAZEL_VERSION_TEXT = '9.3.1\n';
const SPEC_OVERRIDE_FLAG =
  '--override_repository=rattle++antt_src+antt_src=/work/app/.rattlebell/check/workspace/prover-stand-in';

const buildSpecBuildFlags = (x86ModelFlags: string[]): string[] =>
{
  return [
    '--define=checked=take',
    ...x86ModelFlags,
    '--sandbox_default_allow_network=false',
    '--incompatible_strict_action_env',
    '--color=no',
    '--curses=no',
  ];
};

const planSpecWorkspace = (params: {
  packages: Record<string, unknown>;
  rootManifest: Manifest;
  crateManifests: Manifest[];
  commandText?: VerifiedBuildCommandText;
  rattleTreePath?: string;
  x86ModelPath?: string | null;
  treeDownloads?: TreeDownloads | null;
}): ReturnType<typeof planWorkspace> =>
{
  return planWorkspace({
    commandText: params.commandText ?? 'bell check',
    lockfile: lockfileSchema.parse({ formatVersion: 1, packages: params.packages }),
    rootManifest: params.rootManifest,
    crateManifests: buildSpecCrateManifestRecord(params.crateManifests),
    projectFolderPath: SPEC_PROJECT_FOLDER_PATH,
    rattleTreePath: params.rattleTreePath ?? SPEC_RATTLE_TREE_PATH,
    x86ModelPath: params.x86ModelPath ?? null,
    bazelVersionText: SPEC_BAZEL_VERSION_TEXT,
    treeDownloads: params.treeDownloads ?? null,
  });
};

const planSpecRootWorkspace = (params: {
  root: string;
  commandText?: VerifiedBuildCommandText;
  rattleTreePath?: string;
  x86ModelPath?: string;
  treeDownloads?: TreeDownloads | null;
}): ReturnType<typeof planWorkspace> =>
{
  return planSpecWorkspace({
    packages: {},
    rootManifest: buildSpecCrateManifest({ name: 'app', root: params.root }),
    crateManifests: [],
    commandText: params.commandText ?? 'bell check',
    rattleTreePath: params.rattleTreePath ?? SPEC_RATTLE_TREE_PATH,
    x86ModelPath: params.x86ModelPath ?? null,
    treeDownloads: params.treeDownloads ?? null,
  });
};

const getPlannedFileText = (outcome: ReturnType<typeof planWorkspace>, relativePath: string): string =>
{
  const file = getSpecValue(outcome).files.find((candidate) => candidate.relativePath === relativePath);

  if (file === undefined)
  {
    throw new Error(`The plan holds no file ${relativePath}.`);
  }

  return file.text;
};

describe('planWorkspace', () =>
{
  it('plans the files, the copies, and the flags of a library with a chain of dependencies', () =>
  {
    const outcome = planSpecWorkspace({
      packages: {
        geometry: buildSpecRegistryEntry(['text_utils']),
        text_utils: buildSpecRegistryEntry([]),
      },
      rootManifest: buildSpecCrateManifest({ name: 'app', version: '0.4.0', dependencies: { geometry: '^1.0.0' } }),
      crateManifests: [
        buildSpecCrateManifest({ name: 'geometry', version: '1.2.0', root: 'src/geometry.rt' }),
        buildSpecCrateManifest({ name: 'text_utils', version: '3.0.1' }),
      ],
    });

    expect(outcome).toEqual({
      success: true,
      value: {
        workspaceFolderPath: '/work/app/.rattlebell/check/workspace',
        outputFolderPath: '/work/app/.rattlebell/check',
        files: [
          {
            relativePath: 'MODULE.bazel',
            text: `# Written by bell check, which writes it anew on each run.

bazel_dep(name = "rattle")
local_path_override(
    module_name = "rattle",
    path = "/opt/rattle",
)
`,
          },
          { relativePath: '.bazelversion', text: '9.3.1\n' },
          { relativePath: 'prover-stand-in/REPO.bazel', text: '' },
          {
            relativePath: 'prover-stand-in/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

genrule(
    name = "antt",
    outs = ["antt.sh"],
    cmd = "echo 'bell check spared the download of the prover, which a step of this build needs.' >&2; exit 1",
    executable = True,
    visibility = ["//visibility:public"],
)
`,
          },
          {
            relativePath: 'text_utils/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(
    name = "text_utils",
    root = "src/lib.rt",
    deps = ["@rattle//library/std"],
)
`,
          },
          {
            relativePath: 'geometry/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(
    name = "geometry",
    root = "src/geometry.rt",
    deps = ["@rattle//library/std", "//text_utils:text_utils"],
)
`,
          },
          {
            relativePath: 'app/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(
    name = "app",
    root = "src/lib.rt",
    deps = ["@rattle//library/std", "//geometry:geometry"],
)
`,
          },
          {
            relativePath: 'verdict/text_utils/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "verdict",
    root = "src/main.rt",
    deps = ["@rattle//library/std", "//text_utils:text_utils"],
)
`,
          },
          { relativePath: 'verdict/text_utils/src/main.rt', text: 'fn main() {}\n' },
          {
            relativePath: 'verdict/geometry/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "verdict",
    root = "src/main.rt",
    deps = ["@rattle//library/std", "//geometry:geometry"],
)
`,
          },
          { relativePath: 'verdict/geometry/src/main.rt', text: 'fn main() {}\n' },
          {
            relativePath: 'verdict/app/BUILD.bazel',
            text: `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "verdict",
    root = "src/main.rt",
    deps = ["@rattle//library/std", "//app:app"],
)
`,
          },
          { relativePath: 'verdict/app/src/main.rt', text: 'fn main() {}\n' },
        ],
        dependencySourceCopies: [
          {
            packageFolderPath: '/work/app/.rattlebell/crates/text_utils',
            workspaceCrateFolderPath: '/work/app/.rattlebell/check/workspace/text_utils',
          },
          {
            packageFolderPath: '/work/app/.rattlebell/crates/geometry',
            workspaceCrateFolderPath: '/work/app/.rattlebell/check/workspace/geometry',
          },
        ],
        rootSourceCopy: {
          packageFolderPath: '/work/app',
          workspaceCrateFolderPath: '/work/app/.rattlebell/check/workspace/app',
        },
        rootTarget: { bazelPackage: 'app', label: '//app:app' },
        buildFlags: buildSpecBuildFlags([]),
        downloadFlags: { sparingFlags: [SPEC_OVERRIDE_FLAG], plainFlags: ['--lockfile_mode=off'] },
        crates: [
          {
            name: 'text_utils',
            version: '3.0.1',
            kind: 'library',
            rootPath: 'src/lib.rt',
            dependencyNames: [],
            ownTarget: { bazelPackage: 'text_utils', label: '//text_utils:text_utils' },
            verdictTarget: { bazelPackage: 'verdict/text_utils', label: '//verdict/text_utils:verdict' },
          },
          {
            name: 'geometry',
            version: '1.2.0',
            kind: 'library',
            rootPath: 'src/geometry.rt',
            dependencyNames: ['text_utils'],
            ownTarget: { bazelPackage: 'geometry', label: '//geometry:geometry' },
            verdictTarget: { bazelPackage: 'verdict/geometry', label: '//verdict/geometry:verdict' },
          },
          {
            name: 'app',
            version: '0.4.0',
            kind: 'library',
            rootPath: 'src/lib.rt',
            dependencyNames: ['geometry'],
            ownTarget: { bazelPackage: 'app', label: '//app:app' },
            verdictTarget: { bazelPackage: 'verdict/app', label: '//verdict/app:verdict' },
          },
        ],
      },
    });
  });

  it('builds a program root with rattle_binary', () =>
  {
    const outcome = planSpecRootWorkspace({ root: 'src/main.rt' });

    const expectedBuildFileText = `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "app",
    root = "src/main.rt",
    deps = ["@rattle//library/std"],
)
`;

    expect(getPlannedFileText(outcome, 'app/BUILD.bazel')).toBe(expectedBuildFileText);
    expect(outcome.success && outcome.value.crates.map((crate) => crate.kind)).toEqual(['program']);
  });

  it('takes the own target of a program as its verdict, and generates no program for it', () =>
  {
    const plan = getSpecValue(planSpecRootWorkspace({ root: 'src/main.rt' }));
    const ownTarget = { bazelPackage: 'app', label: '//app:app' };

    expect(plan.crates[0]).toMatchObject({ ownTarget: ownTarget, verdictTarget: ownTarget });
    expect(plan.files.filter((file) => file.relativePath.startsWith('verdict/'))).toEqual([]);
  });

  it('generates an empty program that links each library, whose verdict decides the library', () =>
  {
    const outcome = planSpecRootWorkspace({ root: 'src/lib.rt' });
    const plan = getSpecValue(outcome);

    expect(plan.crates.map((crate) => crate.verdictTarget.label)).toEqual(['//verdict/app:verdict']);
    expect(getPlannedFileText(outcome, 'verdict/app/BUILD.bazel')).toBe(
      `# Written by bell check, which writes it anew on each run.

load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "verdict",
    root = "src/main.rt",
    deps = ["@rattle//library/std", "//app:app"],
)
`,
    );
    expect(getPlannedFileText(outcome, 'verdict/app/src/main.rt')).toBe('fn main() {}\n');
  });

  it('gives the workspace of bell prove a folder, headers, and advice of its own', () =>
  {
    const outcome = planSpecRootWorkspace({ root: 'src/lib.rt', commandText: 'bell prove' });
    const plan = getSpecValue(outcome);
    const refusedOutcome = planSpecRootWorkspace({ root: 'src/a:b.rt', commandText: 'bell prove' });

    expect(plan.outputFolderPath).toBe('/work/app/.rattlebell/prove');
    expect(plan.workspaceFolderPath).toBe('/work/app/.rattlebell/prove/workspace');
    expect(plan.rootSourceCopy.workspaceCrateFolderPath).toBe('/work/app/.rattlebell/prove/workspace/app');
    expect(plan.downloadFlags.sparingFlags[0])
      .toBe('--override_repository=rattle++antt_src+antt_src=/work/app/.rattlebell/prove/workspace/prover-stand-in');
    expect(plan.files.filter((file) => file.text.includes('bell check'))).toEqual([]);
    expect(getPlannedFileText(outcome, 'MODULE.bazel')).toContain('# Written by bell prove,');
    expect(getSpecError(refusedOutcome).fix).toContain('`bell prove` again');
  });

  it('names the verdict package so no crate of the project can share its folder', () =>
  {
    const plan = getSpecValue(planSpecWorkspace({
      packages: { verdict: buildSpecRegistryEntry([]) },
      rootManifest: buildSpecCrateManifest({ name: 'app', dependencies: { verdict: '^1.0.0' } }),
      crateManifests: [buildSpecCrateManifest({ name: 'verdict' })],
    }));

    const verdictCrate = plan.crates.find((crate) => crate.name === 'verdict');
    const appCrate = plan.crates.find((crate) => crate.name === 'app');

    expect(verdictCrate?.ownTarget.bazelPackage).toBe('verdict');
    expect(verdictCrate?.verdictTarget.bazelPackage).toBe('verdict_1/verdict');
    expect(appCrate?.verdictTarget.bazelPackage).toBe('verdict_1/app');
  });

  it.each<{ root: string; kind: string; }>([
    { root: 'src/main.rs', kind: 'program' },
    { root: 'src/bin/main.rt', kind: 'program' },
    { root: 'src/domain.rt', kind: 'library' },
    { root: 'src/main.rt.rs', kind: 'library' },
  ])('plans the root $root as a $kind', (testCase) =>
  {
    const outcome = planSpecRootWorkspace({ root: testCase.root });

    expect(outcome.success && outcome.value.crates.map((crate) => crate.kind)).toEqual([testCase.kind]);
  });

  it('names the model of x86 of a proof kit to Bazel through --repo_env', () =>
  {
    const outcome = planSpecRootWorkspace({ root: 'src/lib.rt', x86ModelPath: '/store/proof-kits/kit/x86-model' });

    expect(getSpecValue(outcome).buildFlags)
      .toEqual(buildSpecBuildFlags(['--repo_env=X86_MODEL=/store/proof-kits/kit/x86-model']));
  });

  it.each<{
    title: string;
    treeDownloads: TreeDownloads | null;
    lockfileTexts: string[];
    offlineFlags: string[];
  }>([
    { title: 'without a lockfile', treeDownloads: null, lockfileTexts: [], offlineFlags: [] },
    {
      title: 'with a lockfile alone',
      treeDownloads: { moduleLockfileText: '{"a":1}\n', repositoryCachePath: null },
      lockfileTexts: ['{"a":1}\n'],
      offlineFlags: [],
    },
    {
      title: 'with a lockfile and a repository cache',
      treeDownloads: { moduleLockfileText: '{"b":2}\n', repositoryCachePath: '/kit/offline/cache' },
      lockfileTexts: ['{"b":2}\n'],
      offlineFlags: [
        '--lockfile_mode=error',
        '--repository_cache=/kit/offline/cache',
        '--repository_disable_download',
        '--repo_contents_cache=',
      ],
    },
  ])('spares what a tree $title carries, in the sparing flags alone', (testCase) =>
  {
    const plan = getSpecValue(planSpecRootWorkspace({ root: 'src/main.rt', treeDownloads: testCase.treeDownloads }));
    const lockfiles = plan.files.filter((file) => file.relativePath === 'MODULE.bazel.lock');

    expect(lockfiles.map((file) => file.text)).toEqual(testCase.lockfileTexts);
    expect(plan.downloadFlags).toEqual({
      sparingFlags: [SPEC_OVERRIDE_FLAG, ...testCase.offlineFlags],
      plainFlags: ['--lockfile_mode=off'],
    });
  });

  it('escapes a backslash and a quote in the path of the Rattle tree', () =>
  {
    const outcome = planSpecRootWorkspace({ root: 'src/lib.rt', rattleTreePath: '/opt/rat"tle\\tree' });

    expect(getPlannedFileText(outcome, 'MODULE.bazel')).toContain('    path = "/opt/rat\\"tle\\\\tree",\n');
  });

  it('escapes a quote in a root file path', () =>
  {
    const outcome = planSpecRootWorkspace({ root: 'src/say "hi".rt' });

    expect(getPlannedFileText(outcome, 'app/BUILD.bazel')).toContain('    root = "src/say \\"hi\\".rt",\n');
  });

  it.each<{ title: string; root: string; rattleTreePath: string; messageParts: string[]; }>([
    {
      title: 'a path of the Rattle tree with a line break',
      root: 'src/lib.rt',
      rattleTreePath: '/opt/rat\ntle',
      messageParts: ['"/opt/rat\\ntle"', 'U+000A'],
    },
    {
      title: 'a root with a colon',
      root: 'src/a:b.rt',
      rattleTreePath: SPEC_RATTLE_TREE_PATH,
      messageParts: ['"src/a:b.rt"', 'app', 'the character :', 'Bazel label'],
    },
    {
      title: 'a root with a tab',
      root: 'src/a\tb.rt',
      rattleTreePath: SPEC_RATTLE_TREE_PATH,
      messageParts: ['"src/a\\tb.rt"', 'U+0009', 'Bazel label'],
    },
    {
      title: 'a root outside src',
      root: 'lib.rt',
      rattleTreePath: SPEC_RATTLE_TREE_PATH,
      messageParts: ['"lib.rt"', 'under src/'],
    },
    {
      title: 'a root that is no source file',
      root: 'src/lib.md',
      rattleTreePath: SPEC_RATTLE_TREE_PATH,
      messageParts: ['"src/lib.md"', 'under src/'],
    },
    {
      title: 'a root with an empty segment',
      root: 'src//lib.rt',
      rattleTreePath: SPEC_RATTLE_TREE_PATH,
      messageParts: ['"src//lib.rt"', 'under src/'],
    },
  ])('answers check-path-unsupported for $title', (testCase) =>
  {
    const outcome = planSpecRootWorkspace({ root: testCase.root, rattleTreePath: testCase.rattleTreePath });

    const error = getSpecError(outcome);

    expect(error.code).toBe('check-path-unsupported');
    expect(error.fix).toContain('`bell check` again');

    for (const messagePart of testCase.messageParts)
    {
      expect(error.message).toContain(messagePart);
    }
  });

  it('asks for another version of a locked crate whose root a label refuses', () =>
  {
    const outcome = planSpecWorkspace({
      packages: { geometry: buildSpecRegistryEntry([]) },
      rootManifest: buildSpecCrateManifest({ name: 'app', dependencies: { geometry: '^1.0.0' } }),
      crateManifests: [buildSpecCrateManifest({ name: 'geometry', root: 'src/a:b.rt' })],
    });

    const error = getSpecError(outcome);

    expect(error.code).toBe('check-path-unsupported');
    expect(error.message).toContain('geometry');
    expect(error.fix).toContain('Ask the owner of geometry');
  });

  it('answers the errors of the walk with a fix that names bell check', () =>
  {
    const outcome = planSpecWorkspace({
      packages: {},
      rootManifest: buildSpecCrateManifest({ name: 'app', dependencies: { geometry: '^1.0.0' } }),
      crateManifests: [],
    });

    const error = getSpecError(outcome);

    expect(error.code).toBe('not-installed');
    expect(error.fix).toContain('`bell check` again');
  });
});

describe('buildBazelCommands', () =>
{
  it('puts the own flags first and the labels last, and parts the two forms in the download flags alone', () =>
  {
    const workspace = getSpecValue(planSpecRootWorkspace({ root: 'src/lib.rt' }));

    const commands = buildBazelCommands(workspace, {
      verb: 'run',
      flags: ['--script_path=/work/app/run.sh'],
      targetLabels: ['//app:app.dev', '//other:other'],
    });

    const commandStart = ['bazel', 'run', '--script_path=/work/app/run.sh', ...buildSpecBuildFlags([])];
    const commandEnd = ['--', '//app:app.dev', '//other:other'];

    expect(commands).toEqual({
      sparing: [...commandStart, SPEC_OVERRIDE_FLAG, ...commandEnd],
      plain: [...commandStart, '--lockfile_mode=off', ...commandEnd],
    });
  });
});

describe('isCrateSourcePath', () =>
{
  it.each([
    'src/lib.rt',
    'src/lib.rs',
    'src/geometry/shapes/circle.rt',
    'specs/circle.antt',
    'lemmas/area.antt',
    'proofs/nested/folder/area.antt',
  ])('admits %s', (relativePath) =>
  {
    expect(isCrateSourcePath(relativePath)).toBe(true);
  });

  it.each([
    'BUILD.bazel',
    'MODULE.bazel',
    'src/BUILD.bazel',
    'src/MODULE.bazel',
    'src/notes.md',
    'README.md',
    'lib.rt',
    'src/lib.antt',
    'specs/circle.rt',
    'tests/circle.rt',
    'src//lib.rt',
    'src/./lib.rt',
    'src/../lib.rt',
    '/src/lib.rt',
    'src/',
  ])('refuses %s', (relativePath) =>
  {
    expect(isCrateSourcePath(relativePath)).toBe(false);
  });
});

describe('isCrateSourceFolderPath', () =>
{
  it.each(['src', 'src/geometry/shapes', 'specs', 'lemmas', 'proofs/nested'])('admits %s', (relativeFolderPath) =>
  {
    expect(isCrateSourceFolderPath(relativeFolderPath)).toBe(true);
  });

  it.each(['.rattlebell', '.rattlebell/check/workspace', '.git', 'tests', 'src/../tests', 'src//geometry', ''])(
    'refuses %s',
    (relativeFolderPath) =>
    {
      expect(isCrateSourceFolderPath(relativeFolderPath)).toBe(false);
    },
  );
});
