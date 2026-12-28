import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageVersion, VersionYank } from '@rattlebell/contract/package-document';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { checkRunSchema } from '@rattlebell/contract/checks';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specAcceptedElsewhere,
  specCompiler,
  specDeprecation,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';

import type { AddResult } from './add.ts';

import '../testing/dependency-command-mocks.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { buildSpecPerson } from '../testing/command-context.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedLockfile,
  buildSpecPinnedManifest,
  emptyInstallReport,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { buildSpecIntegrity } from '../testing/package-documents.ts';
import { addCommand } from './add.ts';

vi.mock('../resolve/resolve.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeResolveModule;
});

const runAdd = (
  positionals: string[],
  env: Record<string, string> = {},
  isUnsafe = false,
): Promise<BellResult<AddResult>> =>
{
  return addCommand.run(
    { options: { 'unsafe': isUnsafe, 'allow-failed-proof': false }, positionals: positionals },
    buildSpecCommandContext(env),
  );
};

type FailedProofRun = {
  positionals?: string[];
  isUnsafe?: boolean;
  // null for a person who ends the input.
  answer?: string | null;
  // Whether nobody can answer, as in CI.
  isUnattended?: boolean;
  // The progress and what belongs to it of the run the registry answers, or the error of the load.
  detail?: Record<string, unknown> | BellError;
  // What happens to the project while the question waits.
  editProject?: () => void;
};

type FailedProofOutcome = {
  added: BellResult<AddResult>;
  questions: string[];
  detailRequests: unknown[];
};

const FILE_PATH_VERSION = '@acme/file_path@1.4.0';

const buildFinishedDetail = (answer: Record<string, unknown>): Record<string, unknown> =>
{
  return {
    progress: 'finished',
    finishedAt: '2026-12-02T00:00:00.000Z',
    dependencies: {},
    answer: answer,
    provenance: null,
    checkerImage: null,
  };
};

const goalsUnprovedDetail = buildFinishedDetail({
  state: 'refused',
  cause: {
    kind: 'goals-unproved',
    goals: [{
      place: { path: 'src/lib.rt', line: 12, column: 5 },
      functionName: 'sum_positive',
      message: 'postcondition might not hold',
    }],
    goalCount: 1,
  },
});

const detailLoadError: BellError = {
  code: 'registry-unreachable',
  message: 'The registry did not answer.',
  fix: 'Try again later.',
};

// Runs the command with --allow-failed-proof, at a terminal whose person types the display name unless a case says else.
const runFailedProofAdd = async (params: FailedProofRun = {}): Promise<FailedProofOutcome> =>
{
  const context = buildSpecCommandContext();
  const detailRequests: unknown[] = [];
  const detail = params.detail ?? goalsUnprovedDetail;
  const answer = params.answer === undefined ? '@acme/file_path' : params.answer;
  const person = params.isUnattended === true ? null : buildSpecPerson(answer, params.editProject);

  const added = await addCommand.run(
    {
      options: { 'unsafe': params.isUnsafe ?? false, 'allow-failed-proof': true },
      positionals: params.positionals ?? [FILE_PATH_VERSION],
    },
    {
      ...context,
      askPerson: person?.askPerson ?? null,
      registry: {
        ...context.registry,
        packages: {
          ...context.registry.packages,
          getCheckRun: (request) =>
          {
            detailRequests.push(request);

            // Only an error carries a code.
            return Promise.resolve(
              'code' in detail
                ? { success: false, error: detail as BellError }
                : {
                  success: true,
                  value: checkRunSchema.parse({
                    name: request.name,
                    version: request.version,
                    compiler: specCompiler,
                    queuedAt: '2026-12-01T00:00:00.000Z',
                    ...detail,
                  }),
                },
            );
          },
        },
      },
    },
  );

  return { added: added, questions: person?.questions ?? [], detailRequests: detailRequests };
};

const yamlYank: VersionYank = { message: 'Loses keys with a dot.', yankedAt: '2026-12-01T00:00:00.000Z' };

describe('addCommand', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('acme__file_path', ['1.2.0', '1.4.0']);
    publishSpecPackage('json', ['1.0.0', '1.3.2']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
  });

  it.each(['acme__file_path@^1.2.0', '@acme/file_path@^1.2.0'])('writes the same entry for %s', async (argument) =>
  {
    const added = await runAdd([argument]);

    expect(added).toMatchObject({ success: true, value: { added: [{ name: 'acme__file_path', range: '^1.2.0' }] } });
    expect(specWorld.savedManifests[0]?.dependencies).toEqual({ json: '^1.0.0', acme__file_path: '^1.2.0' });
  });

  it('folds @Acme/File_Path to lower case and writes the caret range of the version it picked', async () =>
  {
    const added = await runAdd(['@Acme/File_Path']);

    expect(added).toMatchObject({ success: true, value: { added: [{ name: 'acme__file_path', range: '^1.4.0' }] } });
    expect(specWorld.savedManifests[0]?.dependencies).toEqual({ json: '^1.0.0', acme__file_path: '^1.4.0' });
  });

  it('keeps the order of the arguments in its result', async () =>
  {
    specWorld.manifest = buildSpecManifest({});

    const added = await runAdd(['json', 'acme__file_path@~1.2.0']);

    expect(added).toMatchObject({
      success: true,
      value: {
        added: [{ name: 'json', range: '^1.3.2' }, { name: 'acme__file_path', range: '~1.2.0' }],
        install: { lockfileChanged: true, downloaded: ['json', 'acme__file_path'], yanks: emptyInstallReport.yanks },
      },
    });
  });

  it('reports a locked yanked version of another dependency in its result and to its reader', async () =>
  {
    publishSpecPackage('yaml', ['0.3.0'], { yanks: { '0.3.0': yamlYank } });
    specWorld.manifest = buildSpecManifest({ yaml: '^0.3.0' });
    specWorld.lockfile = buildSpecLockfile({ yaml: buildLockedRegistryPackage('yaml', '0.3.0') });

    const added = await runAdd(['acme__file_path']);

    expect(added).toMatchObject({
      success: true,
      value: {
        added: [{ name: 'acme__file_path', range: '^1.4.0' }],
        install: { yanks: { yanked: [{ name: 'yaml', version: '0.3.0', yank: yamlYank }], unchecked: [] } },
      },
    });
    expect(drawSpecResult(addCommand, getSpecValue(added)).person).toContain(`
  ▲ Yanked, but still locked: 1 package
    yaml 0.3.0: Loses keys with a dot.
`);
  });

  it('adds a deprecated version like any other, and reports it in its result and to its reader', async () =>
  {
    publishSpecPackage('yaml', ['0.3.0'], { deprecations: { '0.3.0': specDeprecation } });

    const added = await runAdd(['yaml']);

    expect(added).toMatchObject({
      success: true,
      value: {
        added: [{ name: 'yaml', range: '^0.3.0' }],
        install: { deprecated: [{ name: 'yaml', version: '0.3.0', deprecation: specDeprecation }] },
      },
    });
    expect(drawSpecResult(addCommand, getSpecValue(added)).person).toContain(`
  ▲ Deprecated: 1 package
    yaml 0.3.0, succeeded by @acme/fetch: No longer maintained.
`);
  });

  it('writes each package named with --unsafe into unsafeDependencies, takes it out of dependencies, and names the list', async () =>
  {
    const added = await runAdd(['json@^1.3.0', 'acme__file_path'], {}, true);

    expect(added).toMatchObject({
      success: true,
      value: {
        added: [
          { name: 'json', range: '^1.3.0', isUnsafe: true },
          { name: 'acme__file_path', range: '^1.4.0', isUnsafe: true },
        ],
      },
    });
    expect(specWorld.savedManifests[0]?.dependencies).toEqual({});
    expect(specWorld.savedManifests[0]?.unsafeDependencies).toEqual({ json: '^1.3.0', acme__file_path: '^1.4.0' });
    expect(drawSpecResult(addCommand, getSpecValue(added)).plain.split('\n').slice(0, 2)).toEqual([
      'Added json             ^1.3.0, locked at 1.3.2 (in unsafeDependencies)',
      'Added @acme/file_path  ^1.4.0, locked at 1.4.0 (in unsafeDependencies)',
    ]);
  });

  it('moves a package of unsafeDependencies back into dependencies when added without --unsafe', async () =>
  {
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' }, { unsafeDependencies: { acme__file_path: '^1.2.0' } });

    const added = await runAdd(['acme__file_path@^1.4.0']);

    expect(added).toMatchObject({
      success: true,
      value: { added: [{ name: 'acme__file_path', range: '^1.4.0', isUnsafe: false }] },
    });
    expect(specWorld.savedManifests[0]?.dependencies).toEqual({ json: '^1.0.0', acme__file_path: '^1.4.0' });
    expect(specWorld.savedManifests[0]?.unsafeDependencies).toEqual({});
  });

  it('shows what it added with its range and its locked version, then its install', async () =>
  {
    const added = getSpecValue(await runAdd(['acme__file_path']));

    expect(added.install.downloaded).toEqual(['json', 'acme__file_path']);
    expect(drawSpecResult(addCommand, added)).toEqual({
      person: `
  ✓ Added @acme/file_path   ^1.4.0, locked at 1.4.0

  ✓ 2 packages   2 downloaded
  ✓ Lockfile     written
`,
      plain: `Added @acme/file_path  ^1.4.0, locked at 1.4.0
2 packages  2 downloaded
Lockfile    written
Links       2 already in place in .rattlebell/crates
`,
    });
  });

  it('replaces an existing entry of the same name, also a path dependency', async () =>
  {
    specWorld.manifest = buildSpecManifest({ json: { path: '../json' } });

    await runAdd(['json@^1.3.0']);

    expect(specWorld.savedManifests[0]?.dependencies).toEqual({ json: '^1.3.0' });
    expect(specWorld.savedLockfiles[0]?.packages).toMatchObject({ json: { source: 'registry', version: '1.3.2' } });
  });

  it('answers invalid-package-name for a name that is no package name, and writes nothing', async () =>
  {
    const added = await runAdd(['file-path']);

    expect(added).toMatchObject({ success: false, error: { code: 'invalid-package-name' } });
    expect(specWorld.writes).toEqual([]);
  });

  it.each([{ positionals: ['json@not a range'] }, { positionals: [] }])(
    'answers invalid-request for $positionals and writes nothing',
    async ({ positionals }) =>
    {
      const added = await runAdd(positionals);

      expect(added).toMatchObject({ success: false, error: { code: 'invalid-request' } });
      expect(specWorld.writes).toEqual([]);
    },
  );

  it('leaves rattlebell.json unwritten when the resolution fails', async () =>
  {
    specWorld.resolutionError = { code: 'resolution-conflict', message: 'The ranges conflict.', fix: 'Align them.' };

    const added = await runAdd(['acme__file_path']);

    expect(added).toMatchObject({ success: false, error: { code: 'resolution-conflict' } });
    expect(specWorld.writes).toEqual([]);
  });

  it('records the project, then saves the manifest before the lockfile, and all before any package', async () =>
  {
    await runAdd(['acme__file_path']);

    expect(specWorld.writes).toEqual(['record', 'manifest', 'lockfile', 'package', 'package', 'links']);
  });

  it('installs for a pin and a dependency written by hand while it resolves', async () =>
  {
    publishSpecPackage('yaml', ['0.3.0']);
    specWorld.editDuringDocumentRead = () =>
    {
      specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0', yaml: '^0.3.0' });
    };

    const added = await runAdd(['acme__file_path']);

    expect(added).toMatchObject({ success: true });
    expect(specWorld.savedManifests).toEqual([
      buildSpecPinnedManifest({ json: '^1.0.0', yaml: '^0.3.0', acme__file_path: '^1.4.0' }),
    ]);
    expect(specWorld.savedLockfiles).toEqual([
      buildSpecPinnedLockfile({
        json: buildLockedRegistryPackage('json', '1.3.2'),
        yaml: buildLockedRegistryPackage('yaml', '0.3.0'),
        acme__file_path: buildLockedRegistryPackage('acme__file_path', '1.4.0'),
      }),
    ]);
  });

  it.each([
    {
      title: 'breaks rattlebell.json',
      editProject: (): void =>
      {
        specWorld.manifestFailure = {
          code: 'invalid-manifest',
          message: 'rattlebell.json is not JSON.',
          fix: 'Correct it.',
        };
      },
      code: 'invalid-manifest',
    },
    {
      title: 'asks for a range no version satisfies',
      editProject: (): void =>
      {
        specWorld.manifest = buildSpecManifest({ json: '^9.0.0' });
      },
      code: 'version-unsatisfied',
    },
  ])('writes neither file after an edit that $title while it resolves', async ({ editProject, code }) =>
  {
    specWorld.editDuringDocumentRead = editProject;

    const added = await runAdd(['acme__file_path']);

    expect(added).toMatchObject({ success: false, error: { code: code } });
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('resolves even with CI set', async () =>
  {
    const added = await runAdd(['acme__file_path'], { CI: 'true' });

    expect(added).toMatchObject({ success: true });
    expect(specWorld.documentReads).toContain('acme__file_path');
  });
});

const FAILURE_TEXT = `@acme/file_path 1.4.0 is refused, with 1 unproved goal:
  src/lib.rt:12:5 in sum_positive: postcondition might not hold`;
const RETRY_COMMAND = 'bell add @acme/file_path@1.4.0 --allow-failed-proof';

const publishFilePath = (platform: SpecPlatform): void =>
{
  publishSpecPackage('acme__file_path', ['1.2.0', '1.4.0'], { platforms: { '1.4.0': platform } });
};

const editMoments: {
  title: string;
  // Called while the question waits.
  arrangeEdit: (edit: () => void) => void;
}[] = [
  {
    title: 'while the question waits',
    arrangeEdit: (edit) =>
    {
      edit();
    },
  },
  {
    title: 'while it resolves after the answer',
    arrangeEdit: (edit) =>
    {
      specWorld.editDuringDocumentRead = edit;
    },
  },
];

describe('addCommand with --allow-failed-proof', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    specWorld.manifest = buildSpecPinnedManifest({});
  });

  it('shows what failed, takes the typed name, and writes the exact version', async () =>
  {
    publishFilePath('refused');

    const { added, questions, detailRequests } = await runFailedProofAdd();
    const result = getSpecValue(added);

    expect(detailRequests).toEqual([
      { name: 'acme__file_path', version: '1.4.0', compiler: formatCompilerKey(specCompiler) },
    ]);
    expect(questions).toEqual([`
  ▲ @acme/file_path 1.4.0 is refused, with 1 unproved goal:
      src/lib.rt:12:5 in sum_positive: postcondition might not hold
To build with @acme/file_path 1.4.0 although its proof failed, type its name, \`@acme/file_path\`:`]);
    expect(specWorld.savedManifests[0]?.failedProofDependencies).toEqual({ acme__file_path: '1.4.0' });
    expect(result.added).toEqual([
      { name: 'acme__file_path', range: '1.4.0', list: 'failedProofDependencies', isUnsafe: false },
    ]);
    expect(drawSpecResult(addCommand, result).plain.split('\n')[0]).toBe(
      'Added @acme/file_path  1.4.0, locked at 1.4.0 (in failedProofDependencies)',
    );
  });

  it('takes the right name with blanks around it', async () =>
  {
    publishFilePath('refused');

    const { added } = await runFailedProofAdd({ answer: '  @acme/file_path\t' });

    expect(added).toMatchObject({ success: true });
  });

  it.each([
    { title: 'dependencies', manifest: buildSpecPinnedManifest({ acme__file_path: '^1.2.0' }) },
    {
      title: 'unsafeDependencies',
      manifest: buildSpecPinnedManifest({}, { unsafeDependencies: { acme__file_path: '^1.2.0' } }),
    },
  ])('takes the package out of $title', async ({ manifest }) =>
  {
    publishFilePath('refused');
    specWorld.manifest = manifest;

    await runFailedProofAdd();

    expect(specWorld.savedManifests[0]).toMatchObject({
      dependencies: {},
      unsafeDependencies: {},
      failedProofDependencies: { acme__file_path: '1.4.0' },
    });
  });

  it.each(editMoments)('keeps an edit of the manifest made $title', async ({ arrangeEdit }) =>
  {
    publishFilePath('refused');
    publishSpecPackage('json', ['1.0.0']);

    const { added } = await runFailedProofAdd({
      editProject: () =>
      {
        arrangeEdit(() =>
        {
          specWorld.manifest = buildSpecPinnedManifest({}, { unsafeDependencies: { json: '^1.0.0' } });
        });
      },
    });

    expect(added).toMatchObject({ success: true });
    expect(specWorld.savedManifests[0]).toMatchObject({
      unsafeDependencies: { json: '^1.0.0' },
      failedProofDependencies: { acme__file_path: '1.4.0' },
    });
  });

  it.each(editMoments)('writes neither file when the pin changes $title', async ({ arrangeEdit }) =>
  {
    publishFilePath('refused');

    const { added } = await runFailedProofAdd({
      editProject: () =>
      {
        arrangeEdit(() =>
        {
          specWorld.manifest = buildSpecManifest({});
        });
      },
    });

    expect(added).toEqual({
      success: false,
      error: {
        code: 'confirmation-required',
        message:
          'The project changed while the command ran: rattlebell.json holds another pin. The proof that failed may differ now, so the command wrote neither rattlebell.json nor rattlebell.lock.',
        fix: 'Run `bell add @acme/file_path@1.4.0 --allow-failed-proof` again and answer its question anew.',
      },
    });
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.savedLockfiles).toEqual([]);
  });

  it('moves a package of failedProofDependencies back into dependencies when added without the flag', async () =>
  {
    publishFilePath('accepted');
    specWorld.manifest = buildSpecPinnedManifest({}, { failedProofDependencies: { acme__file_path: '1.2.0' } });

    const added = await runAdd(['acme__file_path']);

    expect(added).toMatchObject({ success: true, value: { added: [{ list: 'dependencies', isUnsafe: false }] } });
    expect(specWorld.savedManifests[0]).toMatchObject({
      dependencies: { acme__file_path: '^1.4.0' },
      failedProofDependencies: {},
    });
  });

  it.each([
    {
      title: 'a refused dependency',
      cause: { kind: 'dependency-refused', name: 'acme__geometry', version: '1.2.0' },
      shown: '  ▲ @acme/file_path 1.4.0 is refused, since its dependency @acme/geometry 1.2.0 is refused\n',
    },
    {
      title: 'a source the compiler rejects',
      cause: {
        kind: 'source-rejected',
        message: 'mismatched types',
        place: { path: 'src/lib.rt', line: 3, column: 1 },
      },
      shown: `  ▲ @acme/file_path 1.4.0 is refused, since the compiler rejects its source at src/lib.rt:3:1:
    mismatched types
`,
    },
  ])('shows $title that failed', async ({ cause, shown }) =>
  {
    publishFilePath('refused');

    const { questions } = await runFailedProofAdd({
      detail: buildFinishedDetail({ state: 'refused', cause: cause }),
    });

    expect(questions[0]).toContain(shown);
  });

  it.each([
    { title: 'without a pin', manifest: buildSpecManifest({}) },
    { title: 'with another pin', manifest: buildSpecPinnedManifest({}) },
  ])('names the compiler of the check $title', async ({ manifest }) =>
  {
    publishFilePath([{ compiler: specOtherCompiler, state: 'refused' }]);
    specWorld.manifest = manifest;

    const { detailRequests, questions } = await runFailedProofAdd();

    expect(detailRequests).toMatchObject([{ compiler: formatCompilerKey(specOtherCompiler) }]);
    expect(questions[0]).toContain(`
  ▲ @acme/file_path 1.4.0, checked with Rattle Foundation 0.1.0-preview.2, which this project does
    not pin, is refused, with 1 unproved goal:
      src/lib.rt:12:5 in sum_positive: postcondition might not hold
`);
  });

  it.each([
    { title: 'a range', positionals: ['acme__file_path@^1.4.0'] },
    { title: 'no version', positionals: ['acme__file_path'] },
    { title: 'two packages', positionals: [FILE_PATH_VERSION, 'json@1.0.0'] },
  ])('answers invalid-request for $title and names the command', async ({ positionals }) =>
  {
    const { added, questions } = await runFailedProofAdd({ positionals: positionals });

    expect(added).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(added.success ? null : added.error.fix).toContain(
      '`bell add <name>@<exact version> --allow-failed-proof`',
    );
    expect(questions).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });

  it('refuses both flags together and says which one covers what', async () =>
  {
    const { added } = await runFailedProofAdd({ isUnsafe: true });

    expect(added).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'bell add takes --unsafe or --allow-failed-proof, not both.',
        fix:
          'Use --unsafe for packages the platform has not accepted, which never takes a version it refused, or `bell add <name>@<exact version> --allow-failed-proof` for one version it refused.',
      },
    });
    expect(specWorld.writes).toEqual([]);
  });

  it.each<{ title: string; platform: SpecPlatform; command: string; }>([
    { title: 'accepted', platform: 'accepted', command: '`bell add @acme/file_path@1.4.0`' },
    { title: 'pending', platform: 'pending', command: '`bell add @acme/file_path@1.4.0 --unsafe`' },
    { title: 'undecided', platform: 'undecided', command: '`bell add @acme/file_path@1.4.0 --unsafe`' },
    { title: 'uncheckable', platform: 'uncheckable', command: '`bell add @acme/file_path@1.4.0 --unsafe`' },
    { title: 'not checked', platform: 'not-checked', command: '`bell add @acme/file_path@1.4.0 --unsafe`' },
    {
      title: 'accepted elsewhere',
      platform: specAcceptedElsewhere,
      command: '`bell add @acme/file_path@1.4.0 --unsafe`',
    },
  ])('names the command for a version that is $title', async ({ platform, command }) =>
  {
    publishFilePath(platform);

    const { added, questions, detailRequests } = await runFailedProofAdd();

    expect(added).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(added.success ? null : added.error.fix).toContain(command);
    expect([questions, detailRequests, specWorld.writes]).toEqual([[], [], []]);
  });

  it('says that a version the platform cannot check has no failed proof', async () =>
  {
    publishFilePath('uncheckable');

    const { added } = await runFailedProofAdd();

    expect(added).toMatchObject({
      success: false,
      error: {
        message:
          'The platform did not refuse @acme/file_path 1.4.0, so there is no failed proof to allow: the platform cannot check it, which is no fault found in it.',
      },
    });
  });

  it.each<{ title: string; versions: PackageVersion[]; message: string; }>([
    { title: 'not listed', versions: [], message: '@acme/file_path 1.4.0 is not listed by its registry.' },
    {
      title: 'unpublished',
      versions: [
        buildSpecPackageVersion({
          name: 'acme__file_path',
          version: '1.4.0',
          integrity: buildSpecIntegrity('acme__file_path', '1.4.0'),
          publishedAt: '2025-01-01T00:00:00.000Z',
          state: 'unpublished',
          platform: 'refused',
        }),
      ],
      message: '@acme/file_path 1.4.0 is unpublished.',
    },
  ])('answers version-unsatisfied for a version that is $title', async ({ versions, message }) =>
  {
    specWorld.documents.push(buildSpecPackageDocumentFromVersions({ name: 'acme__file_path', versions: versions }));

    const { added } = await runFailedProofAdd();

    expect(added).toMatchObject({ success: false, error: { code: 'version-unsatisfied', message: message } });
    expect(specWorld.writes).toEqual([]);
  });

  it.each<{ title: string; detail: Record<string, unknown> | BellError; error: Partial<BellError>; }>([
    {
      title: 'does not load',
      detail: detailLoadError,
      error: {
        code: 'registry-unreachable',
        message:
          'The platform refused @acme/file_path 1.4.0, but the check that says what failed did not load: The registry did not answer.',
        fix: 'Try again later.',
      },
    },
    {
      title: 'waits for its next run',
      detail: { progress: 'queued' },
      error: {
        code: 'version-not-accepted',
        message:
          'The registry lists @acme/file_path 1.4.0 as refused, but its latest check is queued and shows no failure, so there is nothing to allow yet.',
      },
    },
    {
      title: 'has another answer',
      detail: buildFinishedDetail({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } }),
      error: {
        code: 'version-not-accepted',
        message:
          'The registry lists @acme/file_path 1.4.0 as refused, but its latest check is undecided and shows no failure, so there is nothing to allow yet.',
      },
    },
    {
      title: 'has a cause of an unknown kind',
      detail: buildFinishedDetail({ state: 'refused', cause: { kind: 'moon-phase' } }),
      error: {
        code: 'version-not-accepted',
        fix: `Update bell to its newest version, then run \`${RETRY_COMMAND}\` again.`,
      },
    },
  ])('stops before the question when the detail $title', async ({ detail, error }) =>
  {
    publishFilePath('refused');

    const { added, questions } = await runFailedProofAdd({ detail: detail });

    expect(added).toMatchObject({ success: false, error: error });
    expect(questions).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });

  it('says what failed and leaves the step to the user where there is no person to ask', async () =>
  {
    publishFilePath('refused');

    const { added } = await runFailedProofAdd({ isUnattended: true });

    expect(added).toEqual({
      success: false,
      error: {
        code: 'confirmation-required',
        message:
          `${FAILURE_TEXT}\nNobody confirmed the entry of @acme/file_path 1.4.0 in failedProofDependencies, because the command runs without a person at a terminal. Nothing was changed.`,
        fix:
          `Run \`${RETRY_COMMAND}\` at a terminal and answer the question with @acme/file_path. An AI agent stops here and leaves the answer to its user.`,
      },
    });
    expect(specWorld.writes).toEqual([]);
  });

  it.each([
    { title: 'another name', answer: '@acme/file_paths', cause: 'the answer was not @acme/file_path' },
    { title: 'an empty line', answer: '', cause: 'the answer was not @acme/file_path' },
    { title: 'the crate name', answer: 'acme__file_path', cause: 'the answer was not @acme/file_path' },
    { title: 'a yes', answer: 'y', cause: 'the answer was not @acme/file_path' },
    { title: 'the end of the input', answer: null, cause: 'the input ended without an answer' },
  ])('changes nothing after $title', async ({ answer, cause }) =>
  {
    publishFilePath('refused');

    const { added } = await runFailedProofAdd({ answer: answer });

    expect(added).toMatchObject({
      success: false,
      error: {
        code: 'confirmation-required',
        message:
          `Nobody confirmed the entry of @acme/file_path 1.4.0 in failedProofDependencies, because ${cause}. Nothing was changed.`,
      },
    });
    expect(specWorld.writes).toEqual([]);
  });
});
