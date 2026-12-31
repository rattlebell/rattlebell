import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildLockfileDocument } from '@rattlebell/contract/lockfile';
import { packageNameSchema } from '@rattlebell/contract/names';

import { loadLockfile } from '../lib/lockfile.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecPerson } from '../testing/command-context.ts';
import { createSpecCheckout, serveSpecLockedApp } from '../testing/locked-project.ts';
import { serveSpecReleases } from '../testing/served-answers.ts';
import { installCommand } from './install.ts';

// Each side has added a different dependency and locked it while 1.0.0 was the newest version.
const createConflict = async () =>
{
  serveSpecLockedApp();
  const { folderPath, machine } = await createSpecCheckout();
  const lockfile = getSpecValue(await loadLockfile(folderPath));

  if (lockfile === null)
  {
    throw new Error('The checkout has no lockfile.');
  }

  const side = (name: string): string =>
  {
    return JSON.stringify({
      ...buildLockfileDocument(lockfile),
      packages: { [name]: lockfile.packages[packageNameSchema.parse(name)] },
    });
  };
  const text = ['<<<<<<< HEAD', side('geometry'), '=======', side('shapes'), '>>>>>>> topic', ''].join('\n');
  const path = join(folderPath, 'rattlebell.lock');

  await writeFile(path, text);

  return { path: path, text: text, machine: machine, folderPath: folderPath, lockfile: lockfile };
};

describe('bell install with a merge conflict in rattlebell.lock', () =>
{
  it.each([null, false])(
    'keeps both locks, writes even an equal plan and then installs frozen with option %s',
    async (option) =>
    {
      const { path, machine, lockfile, folderPath } = await createConflict();
      const person = buildSpecPerson('no');
      const context = { ...machine.buildContext({ isOffline: false }), askPerson: person.askPerson };

      for (const name of ['geometry', 'shapes'])
      {
        serveSpecReleases(
          name,
          ['1.0.0', '1.4.0'].map((version) =>
          {
            return { version: version, files: { 'src/lib.rt': 'pub fn read() {}\n' } };
          }),
        );
      }

      const installed = getSpecValue(
        await installCommand.run({
          positionals: [],
          options: { 'frozen-lockfile': option },
        }, context),
      );

      expect(installed.lockfileChanged).toBe(true);
      expect(installed.packages).toEqual(lockfile.packages);
      expect(getSpecValue(await loadLockfile(folderPath))).toEqual(lockfile);
      expect(await readFile(path, 'utf8')).not.toContain('<<<<<<<');
      expect(person.questions).toEqual([]);
      const again = getSpecValue(
        await installCommand.run({
          positionals: [],
          options: { 'frozen-lockfile': true },
        }, machine.buildContext({ isOffline: true })),
      );

      expect(again.lockfileChanged).toBe(false);
    },
  );

  it.each([true, null])('leaves a conflict in place under CI with option %s', async (option) =>
  {
    const { path, text, machine } = await createConflict();
    const context = { ...machine.buildContext({ isOffline: false }), env: { CI: 'true' } };
    const result = await installCommand.run({ positionals: [], options: { 'frozen-lockfile': option } }, context);

    const error = getSpecError(result);

    expect(error.code).toBe('invalid-lockfile');
    expect(error.message).toContain('merge conflict');
    expect(error.fix).toContain('bell install --no-frozen-lockfile');
    expect(fakeRegistry.requests).toEqual([]);
    expect(await readFile(path, 'utf8')).toBe(text);
  });

  it('keeps every marker when the install cannot finish offline', async () =>
  {
    const { path, text, machine } = await createConflict();
    const result = await installCommand.run({
      positionals: [],
      options: { 'frozen-lockfile': false },
    }, machine.buildContext({ isOffline: true }));

    expect(getSpecError(result).code).toBe('not-stored');
    expect(await readFile(path, 'utf8')).toBe(text);
  });
});
