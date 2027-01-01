import { chmod, mkdir, readdir, readFile, readlink, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { programNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { SpecProgramFile } from '../testing/published-programs.ts';

import { createProgramStore } from '../lib/program-store.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecVersionFile,
  getSpecCommandPath,
  getSpecRecordPath,
  runSpecShell,
  stopAfterSpecRecord,
} from '../testing/kept-programs.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { buildSpecProgramFile, setUpSpecPublishedPackage } from '../testing/published-programs.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { storePruneCommand } from './store.ts';

vi.mock('../toolchain/program-run.ts', { spy: true });

const current = buildSpecVersionFile('http', '1.2.0');
const older = buildSpecVersionFile('http', '1.1.0');

const cache = async (context: CommandContext, file: SpecProgramFile): Promise<string> =>
{
  return getSpecValue(
    await context.programs.addProgram({
      program: { name: programNameSchema.parse(file.program.name), integrity: file.integrity },
      sizeBytes: file.bytes.length,
      content: Readable.from([file.bytes]),
      canBePrivate: false,
    }),
  );
};

const prune = (context: CommandContext, dryRun = false): ReturnType<typeof storePruneCommand.run> =>
{
  return storePruneCommand.run({ options: { programs: true, 'dry-run': dryRun }, positionals: [] }, context);
};

describe('bell store prune --programs', () =>
{
  it('reports an empty store without creating folders or claims in a dry run', async () =>
  {
    const { context, programsFolderPath } = await setUpSpecPublishedPackage({ files: [] });
    const home = dirname(programsFolderPath);
    const before = await readdir(home);
    const result = await runSpecBellInContext(context, ['--json', 'store', 'prune', '--programs', '--dry-run']);

    expect(JSON.parse(result.stdout)).toEqual({
      ok: true,
      result: { isDryRun: true, totalBytes: 0, keptBytes: 0, keptProgramCount: 0, removals: [], freedBytes: 0 },
    });
    expect(await readdir(home)).toEqual(before);
  });

  it('only prunes programs on request, and keeps a command beside other names and versions', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [current] });
    const home = dirname(published.programsFolderPath);
    const context = { ...published.context, store: createPackageStore(join(home, 'store')) };
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    const requests = published.registry.requests.length;
    const alias = buildSpecProgramFile('alias', current.bytes.toString());
    const aliasPath = await cache(context, alias);
    const olderPath = await cache(context, older);
    const packageFolder = join(home, 'store', 'http', '1.2.0');

    expect((await runSpecBellInContext(context, ['store', 'prune'])).exitStatus).toBe(0);
    await mkdir(packageFolder, { recursive: true });

    const preview = getSpecValue(await prune(context, true));
    expect(preview).toEqual({
      isDryRun: true,
      totalBytes: current.bytes.length + older.bytes.length + alias.bytes.length,
      keptBytes: current.bytes.length,
      keptProgramCount: 1,
      removals: [
        { kind: 'program', name: 'alias', integrity: alias.integrity, sizeBytes: alias.bytes.length },
        { kind: 'program', name: 'http', integrity: older.integrity, sizeBytes: older.bytes.length },
      ],
      freedBytes: older.bytes.length + alias.bytes.length,
    });
    const output = drawSpecResult(storePruneCommand, preview);
    expect(output.person).toContain('b store prune --programs');
    expect(output.plain).toContain('Kept 1 program');
    expect(output.plain).toContain(older.integrity);
    expect(await readFile(aliasPath)).toEqual(alias.bytes);
    expect(await readFile(olderPath)).toEqual(older.bytes);

    expect(getSpecValue(await prune(context))).toEqual({ ...preview, isDryRun: false });
    expect(await isPathPresent(aliasPath)).toBe(false);
    expect(await isPathPresent(dirname(olderPath))).toBe(false);
    expect(await isPathPresent(packageFolder)).toBe(true);
    expect(await runSpecShell(context, 'http')).toBe('http 1.2.0');
    expect(getSpecValue(await prune(context))).toMatchObject({ freedBytes: 0, keptProgramCount: 1 });
    expect(published.registry.requests).toHaveLength(requests);
  });

  it('protects the Mac build by its own integrity, even with its link missing', async () =>
  {
    const built = '#!/bin/sh\necho built\n';
    const { context } = await setUpSpecMacPackage({ file: current, builtText: built });
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    const commandPath = getSpecCommandPath(context, 'http');
    const builtPath = await readlink(commandPath);
    const servedPath = await cache(context, current);
    await unlink(commandPath);

    expect(getSpecValue(await prune(context))).toMatchObject({
      keptBytes: built.length,
      freedBytes: current.bytes.length,
    });
    expect(await readFile(builtPath, 'utf8')).toBe(built);
    expect(await isPathPresent(servedPath)).toBe(false);
  });

  it('keeps both ends of an interrupted update even after the command folder changes', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [current] });
    const oldPath = await cache(context, older);
    getSpecError(await addSpecPrograms({ context: stopAfterSpecRecord(context), argument: '@acme/http' }));
    await mkdir(context.commandFolderPath, { recursive: true });
    await symlink(oldPath, getSpecCommandPath(context, 'http'));

    const result = getSpecValue(await prune({ ...context, commandFolderPath: context.cwd }));
    expect(result).toMatchObject({ keptProgramCount: 2, removals: [] });
    expect(await runSpecShell(context, 'http')).toBe('http 1.1.0');
  });

  it('refuses broken records, dangling record links and changed candidate bytes before removing anything', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [] });
    const { context } = published;
    const first = await cache(context, buildSpecVersionFile('a', '1'));
    const last = await cache(context, older);
    const record = await breakSpecRecord(published, 'http');
    expect(getSpecError(await prune(context)).message).toContain(record);
    await unlink(record);
    await symlink(getSpecRecordPath(published, 'gone'), record);
    expect(getSpecError(await prune(context)).message).toContain(record);
    await unlink(record);
    await chmod(last, 0o755);
    await writeFile(last, 'changed');
    expect(getSpecError(await prune(context)).code).toBe('integrity-mismatch');
    expect(await isPathPresent(first)).toBe(true);
    expect(await readFile(last, 'utf8')).toBe('changed');
  });

  it('never follows store links or removes work folders and unknown entries', async () =>
  {
    const { context, programsFolderPath } = await setUpSpecPublishedPackage({ files: [] });
    const old = await cache(context, older);
    const outside = join(context.cwd, 'http');
    await writeFile(outside, current.bytes);
    await symlink(context.cwd, join(programsFolderPath, integrityToHexDigest(current.integrity)));
    await symlink(outside, join(dirname(old), 'link'));
    await writeFile(join(dirname(old), 'notes.txt'), 'notes');
    await mkdir(join(programsFolderPath, '.program-work'));
    expect(getSpecValue(await prune(context))).toMatchObject({ totalBytes: older.bytes.length });
    expect((await readdir(dirname(old))).toSorted()).toEqual(['link', 'notes.txt']);
    expect(await isPathPresent(join(programsFolderPath, '.program-work'))).toBe(true);
    const moved = join(context.cwd, 'moved');
    await rename(programsFolderPath, moved);
    await symlink(moved, programsFolderPath);
    expect(getSpecError(await prune(context)).code).toBe('file-system-failed');
    expect(await readFile(outside)).toEqual(current.bytes);
  });

  it('keeps a program linked from the current command folder without a record', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [] });
    const path = await cache(context, current);
    await mkdir(context.commandFolderPath);
    await symlink(path, getSpecCommandPath(context, 'http'));

    expect(getSpecValue(await prune(context))).toMatchObject({ keptProgramCount: 1, removals: [] });
    expect(await runSpecShell(context, 'http')).toBe('http 1.2.0');
  });

  it('refuses a replacement between planning and deletion and names earlier removals', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [] });
    const first = await cache(context, buildSpecVersionFile('a', '1'));
    const last = await cache(context, older);
    const load = context.programs.loadProgram;
    vi.spyOn(context.programs, 'loadProgram').mockImplementation(async (program) =>
    {
      const result = await load(program);

      if (program.name === 'http')
      {
        await rename(last, join(context.cwd, 'old'));
        await writeFile(last, 'replacement');
      }

      return result;
    });

    const error = getSpecError(await prune(context));
    expect(error.message).toContain('Removed a sha256-');
    expect(await isPathPresent(first)).toBe(false);
    expect(await readFile(last, 'utf8')).toBe('replacement');
  });

  it('holds off pruning through a global change and through bell x, while allowing parallel runs', async () =>
  {
    const { context, programsFolderPath } = await setUpSpecPublishedPackage({ files: [current] });
    const file = await cache(context, current);
    const checkBusy = async (): Promise<void> =>
    {
      expect(getSpecError(await prune(context)).code).toBe('kept-programs-busy');
      expect(await isPathPresent(file)).toBe(true);
    };

    getSpecValue(
      await context.keptPrograms.runExclusively(async () =>
      {
        await checkBusy();
        return { success: true, value: null };
      }),
    );

    const load = context.programs.loadProgram;
    const other = createProgramStore(programsFolderPath);
    const lookup = vi.spyOn(context.programs, 'loadProgram').mockImplementationOnce(async (program) =>
    {
      await checkBusy();
      expect(getSpecValue(await other.runWithPrograms('run', () => load(program)))).toBe(file);
      return load(program);
    });
    // Test the claim through execution on every system, including those that cannot launch this shell fixture.
    vi.mocked(runBuiltProgram).mockImplementationOnce(async ({ programPath }) =>
    {
      expect(programPath).toBe(file);
      await checkBusy();

      return { success: true, value: { kind: 'exited', exitCode: 0 } };
    });
    expect((await runSpecBellInContext(context, ['--json', 'x', '--yes', '@acme/http'])).exitStatus).toBe(0);
    expect(lookup).toHaveBeenCalled();
    expect(runBuiltProgram).toHaveBeenCalledOnce();
    getSpecValue(
      await other.runWithPrograms('prune', async () =>
      {
        const run = await context.programs.runWithPrograms(
          'run',
          () => Promise.resolve({ success: true, value: null }),
        );
        expect(getSpecError(run).code).toBe('kept-programs-busy');
        return { success: true, value: null };
      }),
    );
    expect(getSpecValue(await prune(context))).toMatchObject({ freedBytes: current.bytes.length });
  });
});
