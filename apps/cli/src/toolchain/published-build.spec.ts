import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { BuildOutcome, BuildRun } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { programNameSchema } from '@rattlebell/contract/names';

import { createCompilerStore } from '../lib/compiler-store.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from '../lib/program-store.ts';
import { createPackageStore, STORE_FOLDER_NAME } from '../lib/store.ts';
import { createOtherWaySearch } from '../resolve/published-program.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext, SPEC_MAC_HOST } from '../testing/command-context.ts';
import { specLockedMacBuild, specMacBuildBytes } from '../testing/compiler-release.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { buildSpecPrograms, createSpecProofSystem } from '../testing/proof-system.ts';
import { listLeftWorkFolders, serveSpecHttp, serveSpecVersion } from '../testing/resolved-packages.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { findProgramMachine } from './host.ts';
import { buildPublishedPrograms } from './published-build.ts';

const PROVED_FILE_FIX = '`bell x --bin http @acme/http` runs the proved file of http in Docker.';

const OTHER_VERSION_FIX = 'Run `bell x` with another version of @acme/http, written as <name>@<version>.';

type SpecMac = {
  context: CommandContext;
  proofSystem: SpecProofSystem;
  build: (resolved: ResolvedPackage, names: string[]) => Promise<BellResult<ReadyProgram[]>>;
};

// A Mac that holds its toolchain, with the stores of one home folder.
const createSpecMac = async (
  buildProject: (run: BuildRun) => Promise<BellResult<BuildOutcome>>,
  commandText: 'bell x' | 'bell update -g' = 'bell x',
): Promise<SpecMac> =>
{
  const homeFolderPath = await createTemporaryFolder();
  const compilers = createCompilerStore(join(homeFolderPath, 'compilers'));
  const added = await compilers.addBuild({
    key: specLockedMacBuild,
    archive: Readable.from([specMacBuildBytes]),
    expectedSizeBytes: specMacBuildBytes.length,
  });
  getSpecValue(added);

  const proofSystem = createSpecProofSystem({ buildProject: buildProject });
  const { context } = buildFakeRegistrySpecContext({
    store: createPackageStore(join(homeFolderPath, STORE_FOLDER_NAME)),
    compilers: compilers,
    programs: createProgramStore(join(homeFolderPath, PROGRAMS_FOLDER_NAME)),
    buildProofSystem: proofSystem.buildProofSystem,
    host: SPEC_MAC_HOST,
  });

  return {
    context: context,
    proofSystem: proofSystem,
    build: (resolved, names) =>
    {
      return buildPublishedPrograms({
        context: context,
        resolved: resolved,
        names: names.map((name) => programNameSchema.parse(name)),
        prepared: {
          route: { kind: 'native', pythonPath: '/opt/homebrew/bin/python3' },
          toolchain: specLockedMacBuild,
        },
        commandText: commandText,
        findOtherWay: createOtherWaySearch({
          resolved: resolved,
          machine: findProgramMachine(SPEC_MAC_HOST, null),
          formatRunCall: (name) => `bell x --bin ${name} @acme/http`,
        }),
      });
    },
  };
};

const buildSpecHttpPrograms = (run: BuildRun): Promise<BellResult<BuildOutcome>> =>
{
  return buildSpecPrograms(run, { http: 'the server', admin: 'the console' });
};

describe('buildPublishedPrograms', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
  });

  it('builds the crates of the whole tree from the package store, for release', async () =>
  {
    const resolved = serveSpecHttp();
    const mac = await createSpecMac(buildSpecHttpPrograms);

    getSpecValue(await mac.build(resolved, ['http']));

    expect(mac.proofSystem.starts).toEqual([
      { route: { kind: 'native', pythonPath: '/opt/homebrew/bin/python3' }, commandText: 'bell x' },
    ]);
    expect(mac.proofSystem.buildRuns).toHaveLength(1);
    expect(mac.proofSystem.buildRuns[0]).toMatchObject({
      mode: 'release',
      programNames: ['http'],
      toolchain: { compiler: specLockedMacBuild.compiler },
    });
    expect(mac.proofSystem.buildRuns[0]?.project.crates.map((crate) => [crate.name, crate.folderPath])).toEqual(
      [resolved.dependencies[1], resolved.dependencies[0], { name: resolved.name, ...resolved.version }].map(
        (version) =>
        {
          return version === undefined ? null : [version.name, mac.context.store.getPackageFolderPath(version)];
        },
      ),
    );
  });

  it('keeps the named program alone, whole in the program store, once the work folder is gone', async () =>
  {
    const mac = await createSpecMac(buildSpecHttpPrograms);

    const programs = getSpecValue(await mac.build(serveSpecHttp(), ['admin']));

    expect(mac.proofSystem.buildRuns[0]?.programNames).toEqual(['admin']);

    expect(programs).toEqual([{
      name: 'admin',
      path: expect.any(String) as string,
      integrity: computeIntegrity(Buffer.from('the console')),
      target: 'aarch64-darwin',
      origin: 'built',
    }]);
    expect(await Promise.all(programs.map((program) => readFile(program.path, 'utf8')))).toEqual(['the console']);
    expect(await listLeftWorkFolders(mac.context.store)).toEqual([]);
    expect(getSpecValue(
      await mac.context.programs.loadProgram({
        name: programNameSchema.parse('http'),
        integrity: computeIntegrity(Buffer.from('the server')),
      }),
    )).toBeNull();
  });

  it('answers a second build of the same source with a program of its own integrity', async () =>
  {
    const resolved = serveSpecHttp();
    const contents = ['the first build', 'the second build'];
    const mac = await createSpecMac((run) => buildSpecPrograms(run, { http: contents.shift() ?? '' }));

    const first = getSpecValue(await mac.build(resolved, ['http']));
    const second = getSpecValue(await mac.build(resolved, ['http']));

    expect([...first, ...second].map((program) => program.integrity)).toEqual([
      computeIntegrity(Buffer.from('the first build')),
      computeIntegrity(Buffer.from('the second build')),
    ]);
    expect(new Set(mac.proofSystem.buildRuns.map((run) => basename(run.workFolderPath))).size).toBe(2);
  });

  it('builds nothing where a tarball below the package has another SHA-256', async () =>
  {
    const resolved = serveSpecHttp();
    // Serves other bytes for the version the package was resolved with.
    serveSpecVersion({ name: 'text', rootFilePath: 'src/main.rt' });
    const mac = await createSpecMac(buildSpecHttpPrograms);

    expect(getSpecError(await mac.build(resolved, ['http'])).code).toBe('integrity-mismatch');
    expect(mac.proofSystem.starts).toEqual([]);
  });

  it('sends the user of a rejected source to the proved file, and leaves no work folder', async () =>
  {
    const mac = await createSpecMac(() =>
    {
      return Promise.resolve({
        success: true,
        value: {
          kind: 'sources-rejected',
          errors: [{ crateName: toSpecName('json'), message: 'expected `;`', place: null }],
        },
      });
    });

    expect(getSpecError(await mac.build(serveSpecHttp(), ['http']))).toEqual({
      code: 'build-failed',
      message:
        'The compiler rejects the source of @acme/http 1.0.0 with the toolchain for macOS on Apple silicon:\n  json: expected `;`',
      fix: PROVED_FILE_FIX,
    });
    expect(await listLeftWorkFolders(mac.context.store)).toEqual([]);
  });

  it('passes on a build that fails, and leaves no work folder', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;
    const mac = await createSpecMac(() => Promise.resolve({ success: false, error: failure }));

    expect(getSpecError(await mac.build(serveSpecHttp(), ['http']))).toEqual(failure);
    expect(await listLeftWorkFolders(mac.context.store)).toEqual([]);
  });

  it('refuses a program the source does not hold before it builds', async () =>
  {
    const mac = await createSpecMac(buildSpecHttpPrograms);

    expect(getSpecError(await mac.build(serveSpecHttp(), ['http', 'worker']))).toEqual({
      code: 'program-not-found',
      message: 'The source of @acme/http 1.0.0 holds no program worker.',
      // No file of worker is served either.
      fix: OTHER_VERSION_FIX,
    });
    expect(mac.proofSystem.starts).toEqual([]);
  });

  it('sends the user of bell update -g to bell add -g for another version, since the update takes names alone', async () =>
  {
    const mac = await createSpecMac(buildSpecHttpPrograms, 'bell update -g');

    expect(getSpecError(await mac.build(serveSpecHttp(), ['worker'])).fix).toBe(
      'Run `bell add -g` with another version of @acme/http, written as <name>@<version>.',
    );
  });

  it('throws where the build leaves out a program of the source', async () =>
  {
    const mac = await createSpecMac((run) => buildSpecPrograms(run, { http: 'the server' }));

    await expect(mac.build(serveSpecHttp(), ['admin'])).rejects.toThrow('left no program admin');
    expect(await listLeftWorkFolders(mac.context.store)).toEqual([]);
  });

  it('refuses a source that depends on a package the registry does not list for it', async () =>
  {
    const resolved = serveSpecHttp();
    const mac = await createSpecMac(buildSpecHttpPrograms);

    const error = getSpecError(
      await mac.build({ ...resolved, dependencies: resolved.dependencies.slice(0, 1) }, ['http']),
    );

    expect(error).toEqual({
      code: 'manifest-mismatch',
      message:
        'The source of @acme/http 1.0.0 does not fit what the registry says of it: json depends on text, which the registry does not list.',
      fix: PROVED_FILE_FIX,
    });
  });
});
