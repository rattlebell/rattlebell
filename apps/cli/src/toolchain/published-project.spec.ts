import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';

import { buildBytesAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';
import { attemptProofCrate } from '@rattlebell/proof-system/proof-crate';
import { buildSpecInternalCrate } from '@rattlebell/proof-system/proof-crate.fixtures';

import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { specLockedMacBuild, specMacBuildBytes } from '../testing/compiler-release.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { buildSpecResolvedPackage, serveSpecHttp, serveSpecVersion } from '../testing/resolved-packages.ts';
import { createTemporaryCompilerStore } from '../testing/temporary-compiler-store.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { findMissingBuildTexts, loadPublishedProject } from './published-project.ts';

vi.mock('@rattlebell/proof-system/proof-crate', { spy: true });

const MISMATCH_FIX = 'Take another version.';

const createSpecContext = async (): Promise<CommandContext> =>
{
  return buildFakeRegistrySpecContext({
    store: createPackageStore(await createTemporaryFolder()),
    compilers: await createTemporaryCompilerStore(),
  }).context;
};

const loadSpecProject = (context: CommandContext, resolved: ResolvedPackage): Promise<BellResult<ProofProject>> =>
{
  return loadPublishedProject({
    context: context,
    resolved: resolved,
    commandText: 'bell x',
    mismatchFix: MISMATCH_FIX,
  });
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('findMissingBuildTexts', () =>
{
  it('names each tarball and the toolchain, and nothing once they are there', async () =>
  {
    const resolved = serveSpecHttp();
    const context = await createSpecContext();
    const tarballTexts = [
      'the tarball of @acme/http@1.0.0',
      'the tarball of json@1.0.0',
      'the tarball of text@1.0.0',
    ];

    expect(await findMissingBuildTexts({ context: context, resolved: resolved, toolchain: specLockedMacBuild }))
      .toEqual([
        ...tarballTexts,
        'the toolchain of Rattle Foundation 0.1.0-preview.3 for macOS on Apple silicon',
      ]);
    expect(await findMissingBuildTexts({ context: context, resolved: resolved, toolchain: null })).toEqual([
      ...tarballTexts,
      'the list of the toolchains',
    ]);

    getSpecValue(await loadSpecProject(context, resolved));
    getSpecValue(
      await context.compilers.addBuild({
        key: specLockedMacBuild,
        archive: Readable.from([specMacBuildBytes]),
        expectedSizeBytes: specMacBuildBytes.length,
      }),
    );

    expect(await findMissingBuildTexts({ context: context, resolved: resolved, toolchain: specLockedMacBuild }))
      .toEqual([]);
  });
});

describe('loadPublishedProject', () =>
{
  it('answers each crate after those it depends on, with the programs of the root, and downloads once', async () =>
  {
    const resolved = serveSpecHttp();
    const context = await createSpecContext();

    const project = getSpecValue(await loadSpecProject(context, resolved));

    expect(project.crates.map((crate) => crate.name)).toEqual(['text', 'json', 'acme__http']);
    expect(project.programs.found.map((program) => program.name)).toEqual(['admin']);
    expect(fakeRegistry.requests).toHaveLength(3);

    expect(getSpecValue(await loadSpecProject(context, resolved))).toEqual(project);
    expect(fakeRegistry.requests).toHaveLength(3);
  });

  it('answers the internal crates of each package, also of one named longer than a project may', async () =>
  {
    const folderName = 'c'.repeat(60);
    const json = serveSpecVersion({
      name: 'json',
      rootFilePath: 'src/lib.rt',
      internalCrateFolderNames: [folderName],
    });
    const http = serveSpecVersion({
      name: 'acme__http',
      rootFilePath: 'src/main.rt',
      dependencies: { json: '^1.0.0' },
      internalCrateFolderNames: ['codec'],
    });

    const project = getSpecValue(
      await loadSpecProject(await createSpecContext(), buildSpecResolvedPackage(http, [json])),
    );

    expect(project.crates.map((crate) => crate.internalCrates)).toEqual([
      { found: [buildSpecInternalCrate(`json___${folderName}`)], faults: [] },
      { found: [buildSpecInternalCrate('acme__http___codec')], faults: [] },
    ]);
  });

  it('refuses a source that depends on a package the registry does not list for it, with the fix given', async () =>
  {
    const resolved = serveSpecHttp();

    const error = getSpecError(
      await loadSpecProject(await createSpecContext(), {
        ...resolved,
        dependencies: resolved.dependencies.slice(0, 1),
      }),
    );

    expect(error).toEqual({
      code: 'manifest-mismatch',
      message:
        'The source of @acme/http 1.0.0 does not fit what the registry says of it: json depends on text, which the registry does not list.',
      fix: MISMATCH_FIX,
    });
  });

  it('answers an error of the file system with the folder of the package in the store', async () =>
  {
    const text = serveSpecVersion({ name: 'text', rootFilePath: 'src/lib.rt' });
    const context = await createSpecContext();

    vi.mocked(attemptProofCrate).mockImplementationOnce((source) =>
    {
      return Promise.resolve({
        success: false,
        error: { kind: 'unread', source: source, part: 'internal-crates', code: 'EIO' },
      });
    });

    const error = getSpecError(await loadSpecProject(context, buildSpecResolvedPackage(text, [])));

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toBe(
      `rattlebell could not read the internal crates of ${
        context.store.getPackageFolderPath(text)
      }: the file system answered EIO.`,
    );
  });

  it('refuses a tarball of another package under the name of the version', async () =>
  {
    const text = serveSpecVersion({ name: 'text', rootFilePath: 'src/main.rt' });
    const json = { ...text, name: toSpecName('json') };
    const stored = await fakeRegistry.fetch(`https://r.test${buildTarballPath(text.name, text.version)}`);
    fakeRegistry.answerRoute(`GET ${buildTarballPath(json.name, json.version)}`, [
      buildBytesAnswer(200, new Uint8Array(await stored.arrayBuffer())),
    ]);

    const error = getSpecError(await loadSpecProject(await createSpecContext(), buildSpecResolvedPackage(json, [])));

    expect(error.code).toBe('manifest-mismatch');
    expect(error.message).toContain('rattlebell.json of json 1.0.0 names text 1.0.0');
  });

  it('names the folder to delete where the manifest in the store was damaged', async () =>
  {
    const text = serveSpecVersion({ name: 'text', rootFilePath: 'src/lib.rt' });
    const context = await createSpecContext();
    const resolved = buildSpecResolvedPackage(text, []);
    getSpecValue(await loadSpecProject(context, resolved));
    const folderPath = context.store.getPackageFolderPath(text);
    const manifestPath = join(folderPath, MANIFEST_FILE_NAME);
    // The store takes the write right from the folder too, so the file is written over, never replaced.
    await chmod(manifestPath, 0o644);
    await writeFile(manifestPath, 'no manifest');

    expect(getSpecError(await loadSpecProject(context, resolved)).fix)
      .toBe(`Delete ${folderPath}, then run \`bell x\` again, which downloads the package anew.`);
  });
});
