import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import type { CommandContext } from '../command.ts';

import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';

import { runRemovingToolchain } from '../lib/compiler-claims.ts';
import { createCompilerStore, toLockedBuild } from '../lib/compiler-store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import {
  specBuildBytes,
  specLockedMacBuild,
  specLockedRelease,
  specMacBuildBytes,
  specProofKitBytes,
} from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { findWritableEntryPaths } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { installIntoStore } from '../toolchain/project-toolchain.ts';
import { toolchainRemoveCommand } from './toolchain-remove.ts';

const build = toLockedBuild(specLockedRelease);
const buildContext = async (): Promise<CommandContext> =>
{
  const cwd = await createTemporaryFolder();

  return buildSpecCommandContextFromFetch({
    cwd: cwd,
    env: {},
    compilers: createCompilerStore(join(cwd, 'compilers')),
    fetch: () =>
    {
      throw new Error('A removal never needs the registry.');
    },
    report: vi.fn(),
  });
};

const install = async ({ compilers }: CommandContext): Promise<void> =>
{
  for (const [key, bytes] of [[build, specBuildBytes], [specLockedMacBuild, specMacBuildBytes]] as const)
  {
    getSpecValue(
      await compilers.addBuild({ key: key, archive: Readable.from([bytes]), expectedSizeBytes: bytes.length }),
    );
  }

  getSpecValue(
    await compilers.addProofKit({
      key: specLockedRelease,
      archive: Readable.from([specProofKitBytes]),
      expectedSizeBytes: specProofKitBytes.length,
    }),
  );
};

const remove = (context: CommandContext, options: {
  names?: string[];
  target?: string;
  isDryRun?: boolean;
  onlyProofKit?: boolean;
} = {}) =>
{
  return toolchainRemoveCommand.run({
    positionals: options.names ?? [SPEC_PIN],
    options: {
      target: options.target ?? null,
      'proof-kit': options.onlyProofKit ?? false,
      'dry-run': options.isDryRun ?? false,
    },
  }, context);
};

describe('toolchain remove', () =>
{
  it('previews the matching build and proof kit, removes both offline and makes a repeat a no-op', async () =>
  {
    const context = await buildContext();
    const store = context.compilers;
    await install(context);
    const manifest = join(context.cwd, 'rattlebell.json');
    await writeFile(manifest, JSON.stringify({ rattle: SPEC_PIN }));

    const preview = getSpecValue(await remove(context, { isDryRun: true }));

    expect(preview).toMatchObject({ pin: SPEC_PIN, target: 'x86_64-linux', isDryRun: true });
    expect(preview.folders.map((entry) => entry.part)).toEqual(['build', 'proof-kit']);
    const shown = drawSpecResult(toolchainRemoveCommand, preview);

    for (const text of [shown.person, shown.plain])
    {
      expect(text).toContain('Would remove 2 folders');
      expect(text).toContain(SPEC_PIN);
      expect(text).toContain('x86_64-linux');
    }

    expect(shown.plain).toContain(store.getFolderPath(build));
    expect(shown.plain).toContain(store.getFolderPath(specLockedRelease));
    expect(await store.has(build)).toBe(true);
    expect(await store.has(specLockedRelease)).toBe(true);
    expect(await findWritableEntryPaths([store.getFolderPath(build)])).toEqual([]);

    const removed = getSpecValue(await remove(context));

    expect(removed).toEqual({ ...preview, isDryRun: false });
    expect(drawSpecResult(toolchainRemoveCommand, removed).person).toContain('Removed 2 folders');
    expect(await store.has(build)).toBe(false);
    expect(await store.has(specLockedRelease)).toBe(false);
    expect(await store.has(specLockedMacBuild)).toBe(true);
    expect(await readFile(manifest, 'utf8')).toBe(JSON.stringify({ rattle: SPEC_PIN }));
    const again = getSpecValue(await remove(context));

    expect(again.folders).toEqual([]);
    expect(drawSpecResult(toolchainRemoveCommand, again).plain).toContain('No stored toolchain');
  });

  it('takes the proof kit alone without changing the permissions of files shared with the build', async () =>
  {
    const context = await buildContext();
    await install(context);
    const store = context.compilers;
    const result = getSpecValue(await remove(context, { onlyProofKit: true }));

    expect(result.folders).toEqual([{ part: 'proof-kit', folderPath: store.getFolderPath(specLockedRelease) }]);
    expect(await store.has(specLockedRelease)).toBe(false);
    expect(await store.has(build)).toBe(true);
    expect(await findWritableEntryPaths([store.getFolderPath(build), join(store.getFolderPath(build), 'rattle')]))
      .toEqual([]);
    expect(await readFile(join(store.getFolderPath(build), 'rattle'), 'utf8')).toBe('#!/bin/sh\necho rattle\n');
    expect(getSpecValue(await remove(context, { onlyProofKit: true })).folders).toEqual([]);
  });

  it('selects the Mac build independently of the compiler of a proof', async () =>
  {
    const context = await buildContext();
    await install(context);
    const store = context.compilers;
    const result = getSpecValue(await remove(context, { target: 'aarch64-darwin' }));

    expect(result.folders).toEqual([{ part: 'build', folderPath: store.getFolderPath(specLockedMacBuild) }]);
    expect(await store.has(specLockedMacBuild)).toBe(false);
    expect(await store.has(build)).toBe(true);
    expect(await store.has(specLockedRelease)).toBe(true);
  });

  it('previews and removes saved parts for the selected archives only', async () =>
  {
    const context = await buildContext();
    const partials = [build, specLockedRelease, specLockedMacBuild].map((key) =>
    {
      const target = context.compilers.getFolderPath(key);
      return join(dirname(target), `.partial-${basename(target)}`);
    });

    for (const folder of partials)
    {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'archive'), 'partial');
    }

    const preview = getSpecValue(await remove(context, { onlyProofKit: true, isDryRun: true }));
    expect(preview.folders).toEqual([{ part: 'proof-kit', folderPath: partials[1] }]);
    expect(await context.compilers.has(specLockedRelease)).toBe(false);
    expect(getSpecValue(await remove(context, { onlyProofKit: true })).folders).toEqual(preview.folders);
    expect(getSpecValue(await remove(context)).folders).toEqual([{ part: 'build', folderPath: partials[0] }]);
    expect(getSpecValue(await remove(context)).folders).toEqual([]);
    expect(getSpecValue(await remove(context, { target: 'aarch64-darwin' })).folders)
      .toEqual([{ part: 'build', folderPath: partials[2] }]);
  });

  it('leaves interrupted installs, other pins, ordinary files and unknown folders alone', async () =>
  {
    const context = await buildContext();
    await install(context);
    const root = context.compilers.rootFolderPath;
    const compiler = join(root, formatCompilerKey(build.compiler));
    const otherPin = join(
      root,
      formatCompilerKey(build.compiler).replace(SPEC_PIN, 'rattle-foundation@1.2.3'),
      'b'.repeat(64),
    );
    await mkdir(otherPin, { recursive: true });
    await mkdir(join(compiler, '.unpack-temporary'));
    const otherFolder = '.partial-' + 'e'.repeat(64);
    await mkdir(join(compiler, otherFolder));
    await writeFile(join(compiler, otherFolder, 'other'), 'other');
    await mkdir(join(compiler, '.partial-unknown'));
    await mkdir(join(compiler, 'unknown'));
    await writeFile(join(compiler, 'f'.repeat(64)), 'file');

    expect(getSpecValue(await remove(context)).folders).toHaveLength(2);
    expect((await readdir(compiler)).toSorted()).toEqual([
      otherFolder,
      '.partial-unknown',
      '.unpack-temporary',
      'f'.repeat(64),
      'unknown',
    ]);
    expect(await readdir(otherPin)).toEqual([]);
  });

  it('keeps links at either level and never treats the folders they point to as stored archives', async () =>
  {
    const context = await buildContext();
    const root = context.compilers.rootFolderPath;
    const compiler = join(root, formatCompilerKey(build.compiler));
    const otherBuild = join(context.cwd, 'other');
    const data = join(otherBuild, 'f'.repeat(64));
    await mkdir(data, { recursive: true });
    await mkdir(compiler, { recursive: true });
    await symlink(
      otherBuild,
      join(root, formatCompilerKey(build.compiler).replace(build.compiler.commit, 'b'.repeat(40))),
      'junction',
    );
    await symlink(data, join(compiler, 'a'.repeat(64)), 'junction');

    expect(getSpecValue(await remove(context)).folders).toEqual([]);
    expect(await readdir(data)).toEqual([]);
    expect(await readdir(compiler)).toEqual(['a'.repeat(64)]);
  });

  it('lets readers share a toolchain while only a removal of that pin and target has to wait', async () =>
  {
    const context = await buildContext();
    await install(context);
    const first = context.compilers;
    const second = createCompilerStore(first.rootFolderPath);
    getSpecValue(await installIntoStore(context, build));
    getSpecValue(await installIntoStore(context, specLockedRelease));
    getSpecValue(await installIntoStore({ ...context, compilers: second }, build));

    expect(getSpecError(await remove(context)).code).toBe('toolchain-busy');
    expect(getSpecValue(await remove(context, { isDryRun: true })).folders).toHaveLength(2);
    expect(getSpecValue(await remove(context, { target: 'aarch64-darwin' })).folders).toHaveLength(1);
    await first.release();
    expect(getSpecError(await remove(context, { onlyProofKit: true })).code).toBe('toolchain-busy');
    expect(await first.has(specLockedRelease)).toBe(true);
    await second.release();
    expect(getSpecValue(await remove(context)).folders).toHaveLength(2);
    expect(await readdir(context.cwd)).toEqual(['compilers']);
  });

  it('keeps an installer and a second removal out of an active removal and gives the claim back after a throw', async () =>
  {
    const context = await buildContext();
    await install(context);

    await expect(runRemovingToolchain({
      rootFolderPath: context.compilers.rootFolderPath,
      pin: SPEC_PIN,
      target: 'x86_64-linux',
      run: async () =>
      {
        expect(getSpecError(await installIntoStore(context, build)).code).toBe('toolchain-busy');
        expect(getSpecError(await remove(context)).code).toBe('toolchain-busy');
        throw new Error('removal stopped');
      },
    })).rejects.toThrow('removal stopped');

    await context.compilers.release();
    expect(getSpecValue(await remove(context)).folders).toHaveLength(2);
    expect(await readdir(context.cwd)).toEqual(['compilers']);
  });

  it('does not create a missing store even without --dry-run', async () =>
  {
    const context = await buildContext();

    expect(getSpecValue(await remove(context)).folders).toEqual([]);
    expect(await readdir(context.cwd)).toEqual([]);
  });

  it.each([
    { names: [] },
    { names: [SPEC_PIN, SPEC_PIN] },
    { names: ['*'] },
    { target: 'other' },
    { target: 'aarch64-darwin', onlyProofKit: true },
  ])('refuses an ambiguous or impossible removal %j', async (options) =>
  {
    const context = await buildContext();

    expect(getSpecError(await remove(context, options)).code).toBe('invalid-request');
    expect(await readdir(context.cwd)).toEqual([]);
  });
});
