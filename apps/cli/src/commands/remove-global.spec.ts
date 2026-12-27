import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { RemoveGlobalResult } from './remove-global.ts';

import { KEPT_PROGRAMS_FOLDER_NAME } from '../lib/kept-programs.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  buildSpecVersionFile,
  getSpecCommandPath,
  stopAfterSpecRecord,
} from '../testing/kept-programs.ts';
import { setUpSpecPublishedPackage } from '../testing/published-programs.ts';
import { removeGlobalCommand } from './remove-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');

const removePrograms = (context: CommandContext, names: string[]): Promise<BellResult<RemoveGlobalResult>> =>
{
  return removeGlobalCommand.run({ options: { global: true }, positionals: names }, context);
};

describe('bell remove -g', () =>
{
  it('takes the commands and the record away without a request, and leaves the program store', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });

    getSpecValue(await addSpecPrograms(published.context, '@acme/http'));

    const requestCount = published.registry.requests.length;
    const result = getSpecValue(await removePrograms(published.context, ['@acme/http']));

    expect(result).toEqual({
      packages: [{ name: 'acme__http', removedCommands: ['http', 'migrate'], leftPaths: [] }],
    });
    expect(await readdir(published.context.commandFolderPath)).toEqual([]);
    expect(getSpecValue(await published.context.keptPrograms.loadKeptPackages())).toEqual([]);
    expect(await readdir(published.programsFolderPath)).toHaveLength(2);
    expect(published.registry.requests).toHaveLength(requestCount);
    expect(drawSpecResult(removeGlobalCommand, result).plain).toBe(
      '@acme/http is no longer kept\n  Removed http, migrate\n',
    );
  });

  it('leaves and names what others put in the place of a link', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });
    const commandPath = getSpecCommandPath(context, 'http');

    getSpecValue(await addSpecPrograms(context, '@acme/http'));
    await rm(commandPath);
    await writeFile(commandPath, 'of the person');

    const result = getSpecValue(await removePrograms(context, ['@acme/http']));

    expect(result.packages).toEqual([
      { name: 'acme__http', removedCommands: ['migrate'], leftPaths: [commandPath] },
    ]);
    expect(await readFile(commandPath, 'utf8')).toBe('of the person');
    expect(drawSpecResult(removeGlobalCommand, result).plain).toContain(
      `Left ${commandPath}, which is no link of bell`,
    );
  });

  it('deletes the links in the folder they were made in', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms(context, '@acme/http'));
    getSpecValue(await removePrograms({ ...context, commandFolderPath: join(context.cwd, 'other') }, ['@acme/http']));

    expect(await readdir(context.commandFolderPath)).toEqual([]);
  });

  it('finishes what a stop between the record and the links left open', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecError(await addSpecPrograms(stopAfterSpecRecord(context), '@acme/http'));

    expect(getSpecValue(await removePrograms(context, ['@acme/http'])).packages).toEqual([
      { name: 'acme__http', removedCommands: ['http'], leftPaths: [] },
    ]);
    expect(getSpecValue(await context.keptPrograms.loadKeptPackages())).toEqual([]);
  });

  it('removes nothing where one of the names is not kept', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms(context, '@acme/http'));

    expect(getSpecError(await removePrograms(context, ['@acme/http', '@acme/other']))).toMatchObject({
      code: 'not-found',
      message: 'No program of @acme/other is kept; the kept packages are: @acme/http.',
    });
    expect(await readdir(context.commandFolderPath)).toEqual(['http']);
  });

  it('removes nothing where one of the records is broken, and says what to delete', async () =>
  {
    const { context, programsFolderPath } = await setUpSpecPublishedPackage({ files: [httpFile] });
    const recordPath = join(dirname(programsFolderPath), KEPT_PROGRAMS_FOLDER_NAME, 'acme__other.json');

    getSpecValue(await addSpecPrograms(context, '@acme/http'));
    await mkdir(dirname(recordPath), { recursive: true });
    await writeFile(recordPath, '{');

    expect(getSpecError(await removePrograms(context, ['@acme/http', '@acme/other'])).fix).toContain(recordPath);
    expect(await readdir(context.commandFolderPath)).toEqual(['http']);
  });
});
