import type { KeptPackage, KeptPackageRecord, KeptPrograms } from './kept-programs.ts';

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createKeptPrograms, KEPT_PROGRAMS_FOLDER_NAME } from './kept-programs.ts';

const HTTP_NAME = packageNameSchema.parse('http');
const SCOPED_NAME = packageNameSchema.parse('acme__http');

type KeptProgramsFixture = {
  keptPrograms: KeptPrograms;
  folderPath: string;
};

// The folder does not exist yet, so the first change has to create it.
const createKeptProgramsFixture = async (): Promise<KeptProgramsFixture> =>
{
  const folderPath = join(await createTemporaryFolder(), KEPT_PROGRAMS_FOLDER_NAME);

  return { keptPrograms: createKeptPrograms(folderPath), folderPath: folderPath };
};

const buildKeptPackage = (name: PackageName): KeptPackage =>
{
  const programName = programNameSchema.parse('serve');

  return {
    registryUrl: 'https://registry.example',
    name: name,
    version: versionSchema.parse('1.2.0'),
    dependencies: { [packageNameSchema.parse('file_path')]: versionSchema.parse('0.3.1') },
    requestedPrograms: { kind: 'named', names: [programName] },
    commands: [{
      name: programName,
      path: '/home/user/.local/bin/serve',
      origin: 'proved',
      integrity: computeIntegrity(Buffer.from('serve')),
    }],
  };
};

const buildLoadedRecord = (keptPackage: KeptPackage): KeptPackageRecord =>
{
  return { name: keptPackage.name, keptPackage: { success: true, value: keptPackage } };
};

const getFirstRecordError = (records: KeptPackageRecord[]): BellError =>
{
  const [record] = records;

  if (record === undefined)
  {
    throw new Error('Expected a record, got none.');
  }

  return getSpecError(record.keptPackage);
};

const saveKeptPackage = async (keptPrograms: KeptPrograms, keptPackage: KeptPackage): Promise<void> =>
{
  getSpecValue(await keptPrograms.runExclusively((changes) => changes.saveKeptPackage(keptPackage)));
};

describe('createKeptPrograms', () =>
{
  it('answers no record while nothing is kept, and creates no folder', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();

    expect(await keptPrograms.loadKeptPackages()).toEqual({ success: true, value: [] });
    expect(await readdir(dirname(folderPath))).toEqual([]);
  });

  it('keeps a scoped package beside the flat one of its name, and lists them by name', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();
    const flatPackage: KeptPackage = { ...buildKeptPackage(HTTP_NAME), requestedPrograms: { kind: 'every' } };
    const scopedPackage = buildKeptPackage(SCOPED_NAME);

    await saveKeptPackage(keptPrograms, flatPackage);
    await saveKeptPackage(keptPrograms, scopedPackage);

    expect((await readdir(folderPath)).toSorted()).toEqual(['acme__http.json', 'http.json']);
    expect(await keptPrograms.loadKeptPackages()).toEqual({
      success: true,
      value: [buildLoadedRecord(scopedPackage), buildLoadedRecord(flatPackage)],
    });
  });

  it.skipIf(process.platform === 'win32')('opens the records to the user alone', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();

    await saveKeptPackage(keptPrograms, buildKeptPackage(HTTP_NAME));

    expect(await loadPermissionBits(folderPath)).toBe(0o700);
  });

  it('replaces a record, and deletes it, also when it is gone already', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();
    const newerPackage = { ...buildKeptPackage(HTTP_NAME), version: versionSchema.parse('2.0.0') };

    await saveKeptPackage(keptPrograms, buildKeptPackage(HTTP_NAME));
    await saveKeptPackage(keptPrograms, newerPackage);

    expect(await keptPrograms.loadKeptPackages()).toEqual({ success: true, value: [buildLoadedRecord(newerPackage)] });

    const deleted = await keptPrograms.runExclusively(async (changes) =>
    {
      getSpecValue(await changes.deleteKeptPackage(HTTP_NAME));

      return changes.deleteKeptPackage(HTTP_NAME);
    });

    expect(deleted).toEqual({ success: true, value: null });
    expect(await readdir(folderPath)).toEqual([]);
  });

  it.each([
    { case: 'is cut off', content: '{"name": "acme__ht', fault: 'it is not JSON' },
    { case: 'lacks its fields', content: '{"name": "acme__http"}', fault: 'version: ' },
    {
      case: 'names a relative link',
      content: JSON.stringify({
        ...buildKeptPackage(SCOPED_NAME),
        commands: [{ ...buildKeptPackage(SCOPED_NAME).commands[0], path: 'bin/serve' }],
      }),
      fault: 'commands.0.path: not an absolute path',
    },
    {
      case: 'is the one of another package',
      content: JSON.stringify(buildKeptPackage(HTTP_NAME)),
      fault: 'it names the package http',
    },
  ])('lists a good record beside one that $case, whose error names the file and the way out', async (testCase) =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();
    const brokenFilePath = join(folderPath, 'acme__http.json');

    await saveKeptPackage(keptPrograms, buildKeptPackage(HTTP_NAME));
    await writeFile(brokenFilePath, testCase.content);

    const records = getSpecValue(await keptPrograms.loadKeptPackages());

    expect(records.map((record) => record.name)).toEqual([SCOPED_NAME, HTTP_NAME]);
    expect(records[1]).toEqual(buildLoadedRecord(buildKeptPackage(HTTP_NAME)));

    const error = getFirstRecordError(records);

    expect(error.message).toContain(brokenFilePath);
    expect(error.message).toContain(testCase.fault);
    expect(error.fix).toContain(brokenFilePath);
    expect(error.fix).toContain('`bell add -g @acme/http`');
  });

  it('answers a record nobody can read as an error, and never says to delete it', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();
    const filePath = join(folderPath, 'http.json');

    await mkdir(filePath, { recursive: true });

    expect(getFirstRecordError(getSpecValue(await keptPrograms.loadKeptPackages()))).toEqual({
      code: 'file-system-failed',
      message: `rattlebell could not read its record of kept programs ${filePath}: the file system answered EISDIR.`,
      fix: `Make ${filePath} a file the current user can read, then run the same command again.`,
    });
  });

  it('passes over a file that is no record', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();

    await saveKeptPackage(keptPrograms, buildKeptPackage(HTTP_NAME));
    await writeFile(join(folderPath, 'http.json.0b27e62.tmp'), '{');
    await writeFile(join(folderPath, 'Not-A-Package.json'), '{');
    await writeFile(join(folderPath, '.DS_Store'), '');

    expect(getSpecValue(await keptPrograms.loadKeptPackages())).toHaveLength(1);
  });

  it('refuses a second bell while one changes the records, names it, and lets it in afterwards', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();
    const secondRun = vi.fn(() => Promise.resolve({ success: true as const, value: null }));

    const first = await keptPrograms.runExclusively(async (changes) =>
    {
      const names = await readdir(dirname(folderPath));
      const claimFileName = names.find((name) => name !== KEPT_PROGRAMS_FOLDER_NAME) ?? '';

      expect(getSpecError(await createKeptPrograms(folderPath).runExclusively(secondRun))).toEqual({
        code: 'kept-programs-busy',
        message: `Another bell changes the kept programs, the process ${process.pid}.`,
        fix: `Wait until it has ended, then run the same command again. If no such run exists any more, delete ${
          join(dirname(folderPath), claimFileName)
        }, then run it again.`,
      });

      return changes.saveKeptPackage(buildKeptPackage(HTTP_NAME));
    });

    expect(first).toEqual({ success: true, value: null });
    expect(secondRun).not.toHaveBeenCalled();
    expect(await readdir(dirname(folderPath))).toEqual([KEPT_PROGRAMS_FOLDER_NAME]);
    expect(await createKeptPrograms(folderPath).runExclusively(secondRun)).toEqual({ success: true, value: null });
  });

  it('answers the error of the file system where a file stands in the place of the folder', async () =>
  {
    const { keptPrograms, folderPath } = await createKeptProgramsFixture();

    await writeFile(folderPath, '');

    expect(getSpecError(await keptPrograms.loadKeptPackages()).message).toContain(`list the folder ${folderPath}`);
    expect(
      getSpecError(await keptPrograms.runExclusively(() => Promise.resolve({ success: true, value: null }))).message,
    ).toContain(`create the folder ${folderPath}`);
  });
});
