import { readdir } from 'node:fs/promises';

import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import type { CommandContext } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { SpecMachine } from '../testing/locked-project.ts';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecAcceptedCheck,
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

import { loadNearestProjectFiles } from '../lib/project-files.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST } from '../testing/command-context.ts';
import { SPEC_COMPILER_TEXT, specListedRelease, specLockedTestingRelease } from '../testing/compiler-release.ts';
import { buildSpecContractsDocument, buildSpecContractsRoute } from '../testing/contracts.ts';
import { createSpecDocker } from '../testing/docker.ts';
import {
  createSpecCheckout,
  createSpecMachine,
  installSpecCheckout,
  serveSpecLockedApp,
} from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { buildSpecDocumentRoute, serveSpecArchives, serveSpecToolchainList } from '../testing/served-answers.ts';
import { serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadVersionContracts } from './version-contracts.ts';

const HTTP_CONTRACTS_ROUTE = buildSpecContractsRoute('acme__http', '1.2.0');

const builtHttp: LoadedContracts = {
  origin: 'built',
  document: buildSpecContractsDocument({ name: 'acme__http', version: '1.2.0' }),
};

const notFoundAnswer = buildJsonAnswer(404, { code: 'not-found', message: 'No such route.', fix: 'Name another.' });

// The release a version below was not proved with, as the registry lists it.
const specNewerListedRelease: ImportedToolchain = {
  ...specListedRelease,
  compiler: specLockedTestingRelease.compiler,
  compilerIntegrity: specLockedTestingRelease.compilerIntegrity,
};

type SpecServedVersion = Pick<SpecPackageVersionParams, 'version' | 'platform' | 'yank'> & {
  dependencies?: Record<string, string>;
  // Beside the root file, by its path.
  files?: Record<string, string>;
};

// Puts the versions of a library with their tarballs on the fakeRegistry.
const serveVersions = (name: string, versions: SpecServedVersion[]): void =>
{
  const document = buildSpecPackageDocumentFromVersions({
    name: name,
    versions: versions.map(({ files, dependencies = {}, ...fields }) =>
    {
      const { integrity } = serveSpecTarball({
        manifest: buildSpecCrateManifest({
          name: name,
          version: fields.version,
          root: 'src/lib.rt',
          dependencies: dependencies,
        }),
        files: { 'src/lib.rt': 'pub fn read() {}\n', ...files },
      });

      return buildSpecPackageVersion({
        ...fields,
        name: name,
        integrity: integrity,
        dependencies: dependencies,
      });
    }),
  });

  fakeRegistry.answerRoute(buildSpecDocumentRoute(name), [buildJsonAnswer(200, document)]);
};

// @acme/http 1.2.0, proved with json 1.0.0 and text 1.0.0 below it although json has a newer version. The registry has
// no document of its contracts.
const serveHttp = (fields: Partial<SpecServedVersion> = {}): void =>
{
  serveVersions('acme__http', [{
    version: '1.2.0',
    dependencies: { json: '^1.0.0', text: '^1.0.0' },
    platform: [buildSpecAcceptedCheck([{ json: '1.0.0', text: '1.0.0' }])],
    ...fields,
  }]);
  serveVersions('json', [{ version: '1.0.0' }, { version: '1.1.0' }]);
  serveVersions('text', [{ version: '1.0.0' }]);
  serveSpecToolchainList([specListedRelease]);
  serveSpecArchives(specListedRelease);
  fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [buildJsonAnswer(200, { state: 'none' })]);
};

const load = (context: CommandContext, request: {
  name?: string;
  // Left out, 1.2.0.
  version?: string | null;
  lockfile?: LockfileFormat2 | null;
} = {}): Promise<BellResult<LoadedContracts>> =>
{
  const version = request.version === undefined ? '1.2.0' : request.version;

  return loadVersionContracts({
    context: context,
    commandText: 'bell docs',
    name: packageNameSchema.parse(request.name ?? 'acme__http'),
    version: version === null ? null : versionSchema.parse(version),
    lockfile: request.lockfile ?? null,
    loadDocument: (name) => context.registry.packages.getPackageDocument({ name: name }),
    loadToolchains: async () =>
    {
      const list = await context.registry.toolchains.getToolchainList({});

      return list.success ? { success: true, value: list.value.toolchains } : list;
    },
  });
};

const createMachine = async (
  params: Omit<Parameters<typeof createSpecMachine>[0], 'cwd'> = {},
): Promise<SpecMachine> =>
{
  return createSpecMachine({ ...params, cwd: await createTemporaryFolder() });
};

const loadOnline = (
  machine: SpecMachine,
  request: Parameters<typeof load>[1] = {},
): Promise<BellResult<LoadedContracts>> =>
{
  return load(machine.buildContext({ isOffline: false }), request);
};

const loadOffline = (machine: SpecMachine): Promise<BellResult<LoadedContracts>> =>
{
  fakeRegistry.requests.splice(0);

  return load(machine.buildContext({ isOffline: true }));
};

// Saves the documents of the packages in the store, as any command that reads them does.
const storeDocuments = async (machine: SpecMachine, names: string[]): Promise<void> =>
{
  const context = machine.buildContext({ isOffline: false });

  for (const name of names)
  {
    getSpecValue(await context.registry.packages.getPackageDocument({ name: packageNameSchema.parse(name) }));
  }
};

const storeToolchainList = async (machine: SpecMachine): Promise<void> =>
{
  getSpecValue(await machine.buildContext({ isOffline: false }).registry.toolchains.getToolchainList({}));
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('loadVersionContracts of the registry', () =>
{
  it('answers the document of the registry without its state, and asks for nothing else', async () =>
  {
    const document = {
      ...builtHttp.document,
      functions: builtHttp.document.functions.map((entry) =>
      {
        return { ...entry, findings: [{ claim: 'terminates', state: 'proved' }] };
      }),
    };
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [buildJsonAnswer(200, { state: 'available', ...document })]);
    const machine = await createMachine();

    const loaded = getSpecValue(await loadOnline(machine));

    expect(loaded.origin).toBe('registry');
    expect(loaded.document).toEqual(document);
    expect(loaded.document).not.toHaveProperty('state');
    expect(fakeRegistry.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      HTTP_CONTRACTS_ROUTE,
    ]);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it.each<{ title: string; answer: FakeRegistryAnswer; }>([
    { title: 'has one on its way', answer: buildJsonAnswer(200, { state: 'pending' }) },
    { title: 'has none', answer: buildJsonAnswer(200, { state: 'none' }) },
    { title: 'answers not-found, as one without the route does', answer: notFoundAnswer },
  ])('builds the document where the registry $title', async ({ answer }) =>
  {
    serveHttp();
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [answer]);

    expect(getSpecValue(await loadOnline(await createMachine()))).toEqual(builtHttp);
  });

  it.each<{ code: string; answer: FakeRegistryAnswer; }>([
    { code: 'registry-unreachable', answer: UNREACHABLE_ANSWER },
    {
      code: 'rate-limited',
      answer: buildJsonAnswer(429, { code: 'rate-limited', message: 'Slow.', fix: 'Wait.' }),
    },
  ])('ends with the error $code, and builds nothing', async ({ code, answer }) =>
  {
    serveHttp();
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [answer]);
    const machine = await createMachine();

    expect(getSpecError(await loadOnline(machine)).code).toBe(code);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it('takes the newest version a person can read where none is named', async () =>
  {
    serveVersions('acme__http', [
      { version: '1.2.0' },
      { version: '1.3.0', yank: { yankedAt: '2026-01-02T00:00:00.000Z', message: 'It leaks.' } },
      { version: '1.4.0', platform: 'refused' },
    ]);
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [
      buildJsonAnswer(200, { state: 'available', ...builtHttp.document }),
    ]);

    expect(getSpecValue(await loadOnline(await createMachine(), { version: null })).document.version).toBe('1.2.0');
  });

  it('answers version-unsatisfied for a package without a version to read', async () =>
  {
    serveVersions('acme__http', []);

    expect(getSpecError(await loadOnline(await createMachine(), { version: null })).code).toBe('version-unsatisfied');
  });

  it('answers not-found for a package the registry does not know', async () =>
  {
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [notFoundAnswer]);
    fakeRegistry.answerRoute(buildSpecDocumentRoute('acme__http'), [notFoundAnswer]);

    expect(getSpecError(await loadOnline(await createMachine())).code).toBe('not-found');
  });
});

describe('loadVersionContracts of a build on this machine', () =>
{
  it('reads the version from the package store with the versions it was proved with, and keeps no folder', async () =>
  {
    serveHttp();
    const machine = await createMachine();
    const { store } = machine.buildContext({ isOffline: false });

    getSpecValue(await loadOnline(machine));

    const [run] = machine.proofSystem.contractsRuns;

    expect(run?.project.crates.map((crate) => [crate.name, crate.version])).toEqual([
      ['json', '1.0.0'],
      ['text', '1.0.0'],
      ['acme__http', '1.2.0'],
    ]);
    expect(run?.project.crates.every((crate) => crate.folderPath.startsWith(store.rootFolderPath))).toBe(true);
    expect(run?.toolchain.integrities.proofKitIntegrity).toBeNull();
    expect((await readdir(store.rootFolderPath)).filter((name) => name.startsWith('.program-build-'))).toEqual([]);
  });

  it('hands over no program of the package, also where one of them is broken', async () =>
  {
    serveHttp({ files: { 'bins/serve/src/main.rt': 'fn main() {}\n', 'bins/Broken/src/main.rt': '' } });
    const machine = await createMachine();

    getSpecValue(await loadOnline(machine));

    expect(machine.proofSystem.contractsRuns[0]?.project.programs).toEqual({ found: [], faults: [] });
  });

  it('takes the toolchain that proved the version, also beside a newer one', async () =>
  {
    serveHttp();
    serveSpecToolchainList([specNewerListedRelease, specListedRelease]);
    const machine = await createMachine();

    getSpecValue(await loadOnline(machine));

    expect(machine.proofSystem.contractsRuns[0]?.toolchain.compiler).toEqual(specListedRelease.compiler);
  });

  it('takes the newest toolchain where the registry does not list the one that proved the version', async () =>
  {
    serveHttp({ platform: [buildSpecAcceptedCheck([{ json: '1.0.0', text: '1.0.0' }], specOtherCompiler)] });
    serveSpecToolchainList([specNewerListedRelease, specListedRelease]);
    serveSpecArchives(specNewerListedRelease);
    const machine = await createMachine();

    getSpecValue(await loadOnline(machine));

    expect(machine.proofSystem.contractsRuns[0]?.toolchain.compiler).toEqual(specNewerListedRelease.compiler);
  });

  it('answers toolchain-not-found while the registry lists none, before it downloads a tarball', async () =>
  {
    serveHttp();
    serveSpecToolchainList([]);

    expect(getSpecError(await loadOnline(await createMachine()))).toEqual({
      code: 'toolchain-not-found',
      message: 'The registry lists no toolchain that bell can install yet.',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
    expect(fakeRegistry.requests.map((request) => request.path)).not.toContain(
      buildTarballPath(packageNameSchema.parse('acme__http'), versionSchema.parse('1.2.0')),
    );
  });

  it('sends the user of a rejected source to another version', async () =>
  {
    serveHttp();
    const machine = await createMachine({
      contracts: {
        kind: 'sources-rejected',
        errors: [{ crateName: packageNameSchema.parse('json'), message: 'expected `;`', place: null }],
      },
    });

    expect(getSpecError(await loadOnline(machine))).toEqual({
      code: 'build-failed',
      message:
        'The compiler rejects the source of @acme/http 1.2.0 with the toolchain for x86-64 Linux:\n  json: expected `;`',
      fix: 'Run `bell docs` with another version of @acme/http, written as <name>@<version>.',
    });
  });
});

describe('loadVersionContracts of a version the project locks', () =>
{
  it('reads it through the project, and without a locked toolchain from the package store', async () =>
  {
    serveSpecLockedApp();
    fakeRegistry.answerRoute(buildSpecContractsRoute('shapes', '1.0.0'), [buildJsonAnswer(200, { state: 'none' })]);
    const checkout = await createSpecCheckout();
    await installSpecCheckout(checkout);
    const { folderPath, machine } = checkout;
    const context = machine.buildContext({ isOffline: false });
    const { lockfile } = getSpecValue(await loadNearestProjectFiles(folderPath));

    if (lockfile === null)
    {
      throw new Error('The project of the spec holds no lockfile.');
    }

    const throughProject = getSpecValue(await load(context, { name: 'shapes', version: '1.0.0', lockfile: lockfile }));
    const throughStore = getSpecValue(
      await load(context, {
        name: 'shapes',
        version: '1.0.0',
        lockfile: { formatVersion: 2, packages: lockfile.packages },
      }),
    );

    expect(throughStore).toEqual(throughProject);
    expect(machine.proofSystem.contractsRuns.map((run) => run.project.crates.at(-1)?.folderPath)).toEqual([
      buildCrateLinkFolderPath(folderPath, packageNameSchema.parse('shapes')),
      expect.stringContaining(context.store.rootFolderPath) as unknown,
    ]);
  });

  it('reads another version than the locked one from the package store', async () =>
  {
    serveSpecLockedApp();
    const { folderPath } = await createSpecCheckout();
    const { lockfile } = getSpecValue(await loadNearestProjectFiles(folderPath));
    serveVersions('shapes', [{ version: '1.0.0' }, { version: '2.0.0' }]);
    fakeRegistry.answerRoute(buildSpecContractsRoute('shapes', '2.0.0'), [buildJsonAnswer(200, { state: 'none' })]);

    const loaded = await loadOnline(await createMachine(), { name: 'shapes', version: '2.0.0', lockfile: lockfile });

    expect(getSpecValue(loaded).document.version).toBe('2.0.0');
  });
});

describe('loadVersionContracts offline', () =>
{
  it('builds the document without a request where everything is stored', async () =>
  {
    serveHttp();
    const machine = await createMachine();
    getSpecValue(await loadOnline(machine));

    expect(getSpecValue(await loadOffline(machine))).toEqual(builtHttp);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names every document that is missing in one error', async () =>
  {
    serveHttp();
    const machine = await createMachine();
    await storeDocuments(machine, ['acme__http']);

    const error = getSpecError(await loadOffline(machine));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain('does not hold the document of json and the document of text.');
  });

  it('names the image, each tarball, and the toolchain in one error, and starts nothing', async () =>
  {
    serveHttp();
    const docker = await createSpecDocker('exit 1');
    const machine = await createMachine({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    await storeDocuments(machine, ['acme__http', 'json', 'text']);
    await storeToolchainList(machine);

    const error = getSpecError(await loadOffline(machine));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(
      `does not hold the Docker image the Rattle compiler runs in, the tarball of @acme/http@1.2.0, the tarball of json@1.0.0, the tarball of text@1.0.0, and the toolchain of ${SPEC_COMPILER_TEXT}.`,
    );
    expect(machine.proofSystem.starts).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names the list of the toolchains beside everything else that is missing', async () =>
  {
    serveHttp();
    const docker = await createSpecDocker('exit 1');
    const machine = await createMachine({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    await storeDocuments(machine, ['acme__http', 'json', 'text']);

    expect(getSpecError(await loadOffline(machine)).message).toContain(
      'does not hold the Docker image the Rattle compiler runs in, the tarball of @acme/http@1.2.0, the tarball of json@1.0.0, the tarball of text@1.0.0, and the list of the toolchains.',
    );
  });

  it('keeps Docker from downloading the image', async () =>
  {
    serveHttp();
    const docker = await createSpecDocker('exit 0');
    const machine = await createMachine({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    getSpecValue(await loadOnline(machine));

    getSpecValue(await loadOffline(machine));

    expect(machine.proofSystem.starts).toMatchObject([
      { route: { kind: 'container', imagePull: 'missing' } },
      { route: { kind: 'container', imagePull: 'never' } },
    ]);
  });
});
