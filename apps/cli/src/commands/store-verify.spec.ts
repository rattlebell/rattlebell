import { chmod, lstat, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';

import { takeFolderClaim } from '../lib/folder-claim.ts';
import { saveLockfile } from '../lib/lockfile.ts';
import { CRATE_LINKS_FOLDER_PATH } from '../resolve/crate-links.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { getSpecRunError, getSpecRunResult } from '../testing/bell-run.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { createSpecCheckout, createSpecInstalledCheckout, serveSpecLockedApp } from '../testing/locked-project.ts';
import { serveSpecReleases } from '../testing/served-answers.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { storeVerifyCommand } from './store-verify.ts';

const setUpStore = async () =>
{
  const { machine, folderPath } = await createSpecInstalledCheckout();
  const geometry = await realpath(join(folderPath, CRATE_LINKS_FOLDER_PATH, 'geometry'));
  const source = join(geometry, 'src/lib.rt');
  const context = machine.buildContext({ isOffline: false });

  return {
    context: context,
    machine: machine,
    geometry: geometry,
    source: source,
    folderPath: folderPath,
    run: (...args: string[]) => runSpecBellInContext(context, ['store', 'verify', ...args, '--json']),
  };
};

describe('bell store verify', () =>
{
  it('checks one locked version against its tarball without changing the store or the lockfile', async () =>
  {
    const { run, folderPath, source } = await setUpStore();
    const lockfile = join(folderPath, 'rattlebell.lock');
    const before = await readFile(lockfile);
    const original = await lstat(source);
    const check = await run('geometry');

    expect(check.exitStatus).toBe(0);
    expect(getSpecRunResult(check)).toMatchObject({
      packages: [{ name: 'geometry', version: '1.0.0', difference: null, repaired: false }],
    });
    expect(fakeRegistry.requests.map((request) => request.path)).toEqual(['/registry/tarballs/geometry/1.0.0.tgz']);
    expect((await lstat(source)).ino).toBe(original.ino);
    expect(await readFile(lockfile)).toEqual(before);
  });

  it('asks for the tarball at the path of CI in CI', async () =>
  {
    const { context } = await setUpStore();
    const ciContext = { ...context, env: { ...context.env, CI: 'true' } };

    await runSpecBellInContext(ciContext, ['store', 'verify', 'geometry', '--json']);

    expect(fakeRegistry.requests[0]?.path).toBe('/registry/ci/tarballs/geometry/1.0.0.tgz');
  });

  it('names the first missing file in each package and repairs only on request', async () =>
  {
    const { run, geometry, source } = await setUpStore();
    const original = await readFile(source);
    await chmod(join(geometry, 'src'), 0o755);
    await rm(source);

    const check = await run();
    expect(check.exitStatus).toBe(1);
    expect(getSpecRunResult(check)).toMatchObject({
      packages: [
        { name: 'geometry', difference: { kind: 'missing', path: 'src/lib.rt' }, repaired: false },
        { name: 'shapes', difference: null, repaired: false },
      ],
    });
    await expect(lstat(source)).rejects.toMatchObject({ code: 'ENOENT' });

    const repair = await run('--repair');
    expect(repair.exitStatus).toBe(0);
    expect(getSpecRunResult(repair)).toMatchObject({
      packages: [
        { name: 'geometry', difference: { kind: 'missing', path: 'src/lib.rt' }, repaired: true },
        { name: 'shapes', difference: null, repaired: false },
      ],
    });
    expect(await readFile(source)).toEqual(original);
    expect((await lstat(source)).mode & 0o222).toBe(0);
    expect((await run()).exitStatus).toBe(0);
  });

  it('prints the affected path and a targeted repair in both forms', async () =>
  {
    const { context, geometry } = await setUpStore();
    await chmod(geometry, 0o755);
    await writeFile(join(geometry, 'notes.md'), 'extra file');

    const result = getSpecValue(await storeVerifyCommand.run({ options: { repair: false }, positionals: [] }, context));
    const output = drawSpecResult(storeVerifyCommand, result);

    expect(storeVerifyCommand.exitStatus?.(result)).toBe(1);
    for (const text of [output.plain, output.person])
    {
      expect(text).toContain('geometry 1.0.0');
      expect(text).toContain('notes.md');
      expect(text).toContain('store verify geometry --repair');
    }

    const fixed = getSpecValue(await storeVerifyCommand.run({ options: { repair: true }, positionals: [] }, context));
    const after = drawSpecResult(storeVerifyCommand, fixed);
    expect(after.person).toContain('Repaired geometry 1.0.0');
    expect(after.plain).toContain('Repaired geometry 1.0.0');
    expect(storeVerifyCommand.exitStatus?.(fixed)).toBe(0);
    await expect(lstat(join(geometry, 'notes.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('restores a missing package folder at its locked path without creating project links', async () =>
  {
    serveSpecLockedApp();
    const { folderPath, machine } = await createSpecCheckout();
    const context = machine.buildContext({ isOffline: false });
    const missing = getSpecValue(
      await storeVerifyCommand.run({ options: { repair: false }, positionals: ['geometry'] }, context),
    );

    expect(missing.packages).toMatchObject([{ difference: { kind: 'missing', path: null }, repaired: false }]);
    const fixed = getSpecValue(
      await storeVerifyCommand.run({ options: { repair: true }, positionals: ['geometry'] }, context),
    );
    const [first] = fixed.packages;
    if (first === undefined)
    {
      throw new Error('No package was checked');
    }

    expect(first.repaired).toBe(true);
    expect(await context.store.has(first)).toBe(true);
    await expect(lstat(join(folderPath, CRATE_LINKS_FOLDER_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips path dependencies and refuses to replace one by name', async () =>
  {
    const { folderPath, context, run } = await setUpStore();
    getSpecValue(
      await saveLockfile({
        projectFolderPath: folderPath,
        lockfile: lockfileFormat2Schema.parse({
          formatVersion: 2,
          packages: { local: { source: 'path', path: '../local', dependencies: [] } },
        }),
      }),
    );

    expect(getSpecRunError(await run('local', '--repair')).code).toBe('invalid-request');
    const result = getSpecValue(await storeVerifyCommand.run({ options: { repair: true }, positionals: [] }, context));
    expect(result.packages).toEqual([]);
    expect(drawSpecResult(storeVerifyCommand, result).plain).toContain('No registry packages');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('finds a change of the same size and leaves it in place if the new download fails its check', async () =>
  {
    const { run, source } = await setUpStore();
    const edited = (await readFile(source, 'utf8')).replace('read', 'edit');
    await chmod(source, 0o644);
    await writeFile(source, edited);

    expect(getSpecRunResult(await run('geometry'))).toMatchObject({
      packages: [{ difference: { kind: 'changed', path: 'src/lib.rt' } }],
    });

    serveSpecReleases('geometry', [{ version: '1.0.0', files: { 'src/lib.rt': 'other bytes' } }]);
    expect(getSpecRunError(await run('geometry', '--repair')).code).toBe('integrity-mismatch');
    expect(await readFile(source, 'utf8')).toBe(edited);
  });

  it('finds an extra file and does not follow a link standing in for a folder', async () =>
  {
    const { run, geometry, source } = await setUpStore();
    await chmod(geometry, 0o755);
    const extra = join(geometry, 'extra.md');
    await writeFile(extra, 'notes');
    expect(getSpecRunResult(await run('geometry'))).toMatchObject({
      packages: [{ difference: { kind: 'extra', path: 'extra.md' } }],
    });
    await rm(extra);

    const outside = await createTemporaryFolder();
    const other = join(outside, 'lib.rt');
    await writeFile(other, await readFile(source));
    const directory = join(geometry, 'src');
    await chmod(directory, 0o755);
    await rm(source);
    await rm(directory, { recursive: true });
    await symlink(outside, directory, 'junction');

    expect(getSpecRunResult(await run('geometry'))).toMatchObject({
      packages: [{ difference: { kind: 'changed', path: 'src' } }],
    });
    expect((await lstat(directory)).isSymbolicLink()).toBe(true);
    expect(await readFile(other, 'utf8')).toContain('fn read');
  });

  it('reports an earlier repair if a later archive fails and leaves the other copy alone', async () =>
  {
    const { run, folderPath, source } = await setUpStore();
    const other = join(folderPath, CRATE_LINKS_FOLDER_PATH, 'shapes/src/lib.rt');
    const original = await readFile(source);
    await chmod(source, 0o644);
    await writeFile(source, 'changed');
    serveSpecReleases('shapes', [{ version: '1.0.0', files: { 'src/lib.rt': 'other bytes' } }]);

    const failed = await run('--repair');

    expect(getSpecRunError(failed).code).toBe('integrity-mismatch');
    expect(failed.stderr).toContain('Already repaired in the shared store: geometry');
    expect(await readFile(source)).toEqual(original);
    expect(await readFile(other)).toEqual(original);
  });

  it('leaves a version another repair holds alone', async () =>
  {
    const { run, geometry, source } = await setUpStore();
    await chmod(source, 0o644);
    await writeFile(source, 'changed');
    const release = getSpecValue(
      await takeFolderClaim({
        folderPath: geometry,
        held: { code: 'file-system-failed', holderClause: 'A spec holds this folder', rerunText: 'the same command' },
      }),
    );

    try
    {
      const error = getSpecRunError(await run('geometry', '--repair'));
      expect(error.code).toBe('file-system-failed');
      expect(error.message).toContain('Another bell is repairing this stored package');
      expect(await readFile(source, 'utf8')).toBe('changed');
    }
    finally
    {
      await release();
    }

    expect((await run('geometry', '--repair')).exitStatus).toBe(0);
    expect(await readFile(source, 'utf8')).toContain('fn read');
  });

  it('refuses another name and offline mode before any request', async () =>
  {
    const { run, machine } = await setUpStore();
    expect(getSpecRunError(await run('unrelated')).code).toBe('not-in-graph');
    expect(getSpecRunError(await run('geometry', 'shapes')).code).toBe('invalid-request');
    const offline = machine.buildContext({ isOffline: true });
    const check = await runSpecBellInContext(offline, ['store', 'verify', '--repair', '--offline', '--json']);
    expect(getSpecRunError(check).code).toBe('network-required');
    expect(fakeRegistry.requests).toEqual([]);
  });
});
