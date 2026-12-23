import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { VersionYank } from '@rattlebell/contract/index-document';

import type { AddResult } from './add.ts';

import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  emptyLockfileYankReport,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { addCommand } from './add.ts';
import { formatInstallSummary } from './install.ts';

vi.mock('../lib/project.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeProjectModule;
});
vi.mock('../lib/lockfile.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeLockfileModule;
});
vi.mock('../resolve/resolve.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeResolveModule;
});
vi.mock('../lib/links.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeLinksModule;
});

const runAdd = (
  positionals: string[],
  env: Record<string, string> = {},
  isUnsafe = false,
): Promise<BellResult<AddResult>> =>
{
  return addCommand.run({ options: { unsafe: isUnsafe }, positionals: positionals }, buildSpecCommandContext(env));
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
        install: { lockfileChanged: true, downloaded: ['json', 'acme__file_path'], yanks: emptyLockfileYankReport },
      },
    });
  });

  it('reports a locked yanked version of another dependency in its result and its text', async () =>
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
    expect(added.success ? addCommand.text(added.value).split('\n') : null).toContain(
      'yaml 0.3.0 is yanked. It stays installed from rattlebell.lock, but a new resolution does not take it. Message of the yank: Loses keys with a dot.',
    );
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
    expect(added.success ? addCommand.text(added.value).split('\n').slice(0, 2) : null).toEqual([
      'Added json ^1.3.0 to unsafeDependencies.',
      'Added @acme/file_path ^1.4.0 to unsafeDependencies.',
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

  it('ends its text with the summary of its install', async () =>
  {
    const added = await runAdd(['acme__file_path']);

    if (!added.success)
    {
      throw new Error(added.error.message);
    }

    expect(added.value.install.downloaded).toEqual(['json', 'acme__file_path']);
    expect(addCommand.text(added.value)).toBe(`Added @acme/file_path ^1.4.0.
${formatInstallSummary(added.value.install)}`);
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

  it('answers the failure of the record of the project and writes no manifest', async () =>
  {
    specWorld.linkedProjectFailure = {
      code: 'file-system-failed',
      message: 'rattlebell could not create the folder /store/.projects: the file system answered EACCES.',
      fix: 'Fix the rights of /store.',
    };

    const added = await runAdd(['acme__file_path']);

    expect(added).toEqual({ success: false, error: specWorld.linkedProjectFailure });
    expect(specWorld.writes).toEqual([]);
  });

  it('resolves even with CI set', async () =>
  {
    const added = await runAdd(['acme__file_path'], { CI: 'true' });

    expect(added).toMatchObject({ success: true });
    expect(specWorld.indexReads).toContain('acme__file_path');
  });
});
