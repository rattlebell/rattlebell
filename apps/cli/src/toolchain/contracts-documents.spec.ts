import { dirname } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';
import type { ContractsOutcome } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';
import type { LoadedContracts, VersionFixes } from './contracts-documents.ts';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { foreignLineSchema, foreignTextSchema } from '@rattlebell/contract/foreign-text';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { buildSpecAcceptedCheck } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildNotStoredError } from '../lib/offline.ts';
import { buildSpecContracts, buildSpecFunction } from '../resolve/contracts/contracts.fixtures.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST, SPEC_UNSUPPORTED_HOST } from '../testing/command-context.ts';
import {
  SPEC_COMPILER_TEXT,
  specListedMacBuild,
  specListedRelease,
  specLockedRelease,
  specLockedTestingRelease,
} from '../testing/compiler-release.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { specAppManifest } from '../testing/project-crates.ts';
import {
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { SPEC_YANK, SPEC_YOUNG_FIELDS } from '../testing/published-programs.ts';
import { listLeftWorkFolders, serveSpecVersion } from '../testing/resolved-packages.ts';
import {
  buildSpecContractsRoute,
  buildSpecDocumentRoute,
  serveSpecArchives,
  serveSpecToolchainList,
  serveSpecVersions,
} from '../testing/served-answers.ts';
import { loadProjectContracts, loadVersionContracts } from './contracts-documents.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const newerListedRelease: ImportedToolchain = {
  ...specListedRelease,
  compiler: specLockedTestingRelease.compiler,
  compilerIntegrity: specLockedTestingRelease.compilerIntegrity,
};

const emptyContracts: ContractsOutcome = { kind: 'loaded', functions: [], types: [] };

const answerContracts = (outcome: ContractsOutcome): SpecProofSystem =>
{
  return createSpecProofSystem({ loadContracts: () => Promise.resolve({ success: true, value: outcome }) });
};

const rejectedOutcome: ContractsOutcome = {
  kind: 'sources-rejected',
  errors: [{
    crateName: toSpecName('json'),
    message: 'expected `;`\u001b[2J',
    place: { path: 'src/\u202elib.rt', line: 3, column: 7 },
  }],
};

const httpContractsRoute = buildSpecContractsRoute('acme__http', '1.0.0');

type SpecPublishedFields = {
  httpFields?: Partial<SpecPackageVersionParams>;
  jsonFields?: Partial<SpecPackageVersionParams>;
};

// @acme/http 1.0.0, a library proved with json 1.0.0.
const serveSpecPublished = (fields: SpecPublishedFields): void =>
{
  const json = serveSpecVersion({ name: 'json', rootFilePath: 'src/lib.rt' });
  const http = serveSpecVersion({
    name: 'acme__http',
    rootFilePath: 'src/lib.rt',
    dependencies: { json: '^1.0.0' },
  });

  serveSpecVersions([{ ...fields.jsonFields, ...json }]);
  serveSpecVersions([{
    dependencies: { json: '^1.0.0' },
    platform: [buildSpecAcceptedCheck([{ json: '1.0.0' }])],
    ...fields.httpFields,
    ...http,
  }]);
};

type SpecContractsMachine = {
  context: CommandContext;
  proofSystem: SpecProofSystem;
};

// A machine that installed nothing yet and stands in no project.
const createSpecContractsMachine = async (params: {
  proofSystem?: SpecProofSystem;
  host?: CommandContext['host'];
  env?: Record<string, string>;
} = {}): Promise<SpecContractsMachine> =>
{
  const { proofSystem, buildContext } = await createSpecMachine({
    cwd: '/nowhere',
    host: params.host,
    env: params.env,
    proofSystem: params.proofSystem ?? answerContracts(emptyContracts),
  });

  return { context: buildContext({ isOffline: false }), proofSystem: proofSystem };
};

const toOfflineContext = (context: CommandContext): CommandContext =>
{
  return { ...context, offline: specOfflineRun };
};

const specFixes: VersionFixes = { notTaken: 'Take the other way.', sourceAtFault: 'Leave the source' };

const loadSpecVersion = (
  context: CommandContext,
  options: { version?: string; toolchains?: BellResult<ListedToolchain[]>; } = {},
): Promise<BellResult<LoadedContracts>> =>
{
  return loadVersionContracts({
    context: context,
    commandText: 'bell diff',
    name: toSpecName('acme__http'),
    version: versionSchema.parse(options.version ?? '1.0.0'),
    fixes: specFixes,
    loadDocument: (name) => context.registry.packages.getPackageDocument({ name: name }),
    loadToolchains: () => Promise.resolve(options.toolchains ?? { success: true, value: [specListedRelease] }),
  });
};

const serveSpecToolchain = (toolchain: ImportedToolchain): void =>
{
  serveSpecToolchainList([toolchain]);
  serveSpecArchives(toolchain);
};

const listDownloadPaths = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path).filter((path) => !path.startsWith('/api/v1/'));
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('loadVersionContracts', () =>
{
  it('builds the document with the compiler that proved the version, and leaves no work folder', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();

    const loaded = getSpecValue(await loadSpecVersion(machine.context));

    expect(loaded).toEqual({
      origin: 'version-build',
      document: {
        formatVersion: 1,
        name: 'acme__http',
        version: '1.0.0',
        compiler: specLockedRelease.compiler,
        functions: [],
        types: [],
      },
    });
    expect(machine.proofSystem.starts).toEqual([
      { route: { kind: 'native', pythonPath: '/usr/bin/python3' }, commandText: 'bell diff' },
    ]);

    const [run] = machine.proofSystem.contractsRuns;

    expect(machine.proofSystem.contractsRuns).toHaveLength(1);
    expect(run?.project.crates.map((crate) => crate.name)).toEqual(['json', 'acme__http']);
    expect(run?.toolchain.integrities).toMatchObject({ proofKitIntegrity: null });
    expect(run?.timeoutSeconds).toBeNull();
    expect(dirname(run?.workFolderPath ?? '')).toBe(machine.context.store.rootFolderPath);
    expect(await listLeftWorkFolders(machine.context.store)).toEqual([]);
  });

  it('takes the contracts the registry serves, also on a machine that cannot run the compiler', async () =>
  {
    const document = buildSpecContracts({
      name: 'acme__http',
      compiler: specLockedRelease.compiler,
      functions: [buildSpecFunction('acme__http::read')],
    });
    fakeRegistry.answerRoute(httpContractsRoute, [buildJsonAnswer(200, { state: 'available', ...document })]);
    const machine = await createSpecContractsMachine({ host: SPEC_UNSUPPORTED_HOST });

    const loaded = getSpecValue(await loadSpecVersion(machine.context));

    expect(loaded.origin).toBe('registry');
    expect(loaded.document).toMatchObject(document);
    expect(fakeRegistry.requests).toHaveLength(1);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it.each([
    { title: 'has none yet', answer: buildJsonAnswer(200, { state: 'pending' }) },
    {
      title: 'does not serve the route',
      answer: buildJsonAnswer(404, { code: 'not-found', message: 'No such route.', fix: 'Check the path.' }),
    },
  ])('builds the document where the registry $title', async (testCase) =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    fakeRegistry.answerRoute(httpContractsRoute, [testCase.answer]);
    const machine = await createSpecContractsMachine();

    expect(getSpecValue(await loadSpecVersion(machine.context)).origin).toBe('version-build');
  });

  it('downloads nothing again for a second call, and asks the registry for no contracts offline', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();
    const first = getSpecValue(await loadSpecVersion(machine.context));
    const downloadPaths = listDownloadPaths();

    // Both tarballs and the build of the toolchain, without its proof kit.
    expect(downloadPaths).toHaveLength(3);
    expect(getSpecValue(await loadSpecVersion(machine.context))).toEqual(first);

    fakeRegistry.answerRoute(httpContractsRoute, [UNREACHABLE_ANSWER]);

    expect(getSpecValue(await loadSpecVersion(toOfflineContext(machine.context)))).toEqual(first);
    expect(listDownloadPaths()).toEqual(downloadPaths);
  });

  it('takes the newest toolchain where the registry lists none of that compiler, and names it', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(newerListedRelease);
    const machine = await createSpecContractsMachine();

    const loaded = getSpecValue(
      await loadSpecVersion(machine.context, {
        toolchains: { success: true, value: [specListedMacBuild, newerListedRelease] },
      }),
    );

    expect(loaded.document.compiler).toEqual(newerListedRelease.compiler);
  });

  it.each<{ title: string; fields: SpecPublishedFields; }>([
    { title: 'yanked', fields: { httpFields: { yank: SPEC_YANK } } },
    { title: 'younger than the minimum release age', fields: { httpFields: SPEC_YOUNG_FIELDS } },
    { title: 'above a yanked and young one', fields: { jsonFields: { yank: SPEC_YANK, ...SPEC_YOUNG_FIELDS } } },
  ])('takes a version that is $title', async (testCase) =>
  {
    serveSpecPublished(testCase.fields);
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();

    expect(getSpecValue(await loadSpecVersion(machine.context)).origin).toBe('version-build');
  });

  it('refuses a version the registry does not list and one the platform did not accept, before a download', async () =>
  {
    serveSpecPublished({ httpFields: { platform: 'pending' } });
    fakeRegistry.answerRoute(buildSpecContractsRoute('acme__http', '1.2.0'), [
      buildJsonAnswer(404, { code: 'not-found', message: 'No version 1.2.0.', fix: 'Check the version.' }),
    ]);
    const machine = await createSpecContractsMachine();

    expect(getSpecError(await loadSpecVersion(machine.context, { version: '1.2.0' })))
      .toMatchObject({ code: 'version-unsatisfied', fix: 'Take the other way.' });
    expect(getSpecError(await loadSpecVersion(machine.context)))
      .toMatchObject({ code: 'version-not-accepted', fix: 'Take the other way.' });
    expect(listDownloadPaths()).toEqual([]);
  });

  it('refuses where no set of the packages below fits', async () =>
  {
    serveSpecPublished({ jsonFields: { platform: 'refused' } });
    const machine = await createSpecContractsMachine();

    expect(getSpecError(await loadSpecVersion(machine.context)).code).toBe('resolution-conflict');
  });

  it.each([
    { title: 'its contracts', route: httpContractsRoute },
    { title: 'its document', route: buildSpecDocumentRoute('acme__http') },
  ])('passes on an error of the registry for $title', async (testCase) =>
  {
    serveSpecPublished({});
    fakeRegistry.answerRoute(testCase.route, [UNREACHABLE_ANSWER]);
    const machine = await createSpecContractsMachine();

    expect(getSpecError(await loadSpecVersion(machine.context)).code).toBe('registry-unreachable');
  });

  it('answers toolchain-not-found where the registry lists none bell installs', async () =>
  {
    serveSpecPublished({});
    const machine = await createSpecContractsMachine();

    expect(
      getSpecError(
        await loadSpecVersion(machine.context, { toolchains: { success: true, value: [specListedMacBuild] } }),
      ),
    ).toEqual({
      code: 'toolchain-not-found',
      message: 'The registry lists no toolchain that bell can install yet.',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
  });

  it('downloads nothing on a machine that cannot run the compiler', async () =>
  {
    serveSpecPublished({});
    const machine = await createSpecContractsMachine({ host: SPEC_UNSUPPORTED_HOST });

    expect(getSpecError(await loadSpecVersion(machine.context)).code).toBe('host-unsupported');
    expect(listDownloadPaths()).toEqual([]);
  });

  it('finds Docker also on a machine that installed nothing yet', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const docker = await createSpecDocker('exit 0');
    const machine = await createSpecContractsMachine({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });

    getSpecValue(await loadSpecVersion(machine.context));

    expect(machine.proofSystem.starts).toMatchObject([{ route: { kind: 'container' } }]);
  });

  it('names the image, each tarball, and the toolchain in one error offline', async () =>
  {
    serveSpecPublished({});
    const docker = await createSpecDocker('exit 1');
    const machine = await createSpecContractsMachine({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });

    const error = getSpecError(await loadSpecVersion(toOfflineContext(machine.context)));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(
      `does not hold the Docker image the Rattle compiler runs in, the tarball of @acme/http@1.0.0, the tarball of json@1.0.0, and the toolchain of ${SPEC_COMPILER_TEXT}.`,
    );
    expect(listDownloadPaths()).toEqual([]);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it('names the list of the toolchains beside the tarballs where it is not stored either', async () =>
  {
    serveSpecPublished({});
    const machine = await createSpecContractsMachine();

    const error = getSpecError(
      await loadSpecVersion(toOfflineContext(machine.context), {
        toolchains: { success: false, error: buildNotStoredError(['an answer of the registry']) },
      }),
    );

    expect(error.message).toContain(
      'does not hold the tarball of @acme/http@1.0.0, the tarball of json@1.0.0, and the list of the toolchains.',
    );
  });

  it('sends the user the way of the caller or to the source where that one does not fit the registry', async () =>
  {
    serveSpecPublished({
      httpFields: { dependencies: {}, platform: [buildSpecAcceptedCheck([{}])] },
    });
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();

    const error = getSpecError(await loadSpecVersion(machine.context));

    expect(error.code).toBe('manifest-mismatch');
    expect(error.fix).toContain('Leave the source, or read the contracts in the source of this one');
    expect(machine.proofSystem.contractsRuns).toEqual([]);
  });

  it('names each place of a rejected source without a character nobody sees, and leaves no work folder', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine({ proofSystem: answerContracts(rejectedOutcome) });

    const error = getSpecError(await loadSpecVersion(machine.context));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('The compiler rejects the source of @acme/http 1.0.0 or of a package below it:');
    expect(error.message).toContain('json src/');
    expect(error.message).not.toMatch(/[\u001b\u202e]/u);
    expect(error.fix).toContain('Leave the source, or read the contracts in the source of this one');
    expect(await listLeftWorkFolders(machine.context.store)).toEqual([]);
  });
});

describe('loadProjectContracts', () =>
{
  it('builds the document of the project in its kept work folder, with the toolchain it pins', async () =>
  {
    const proofSystem = answerContracts(emptyContracts);
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const loaded = getSpecValue(await loadProjectContracts({ context: project.context, commandText: 'bell diff' }));

    expect(loaded).toMatchObject({
      origin: 'project-build',
      document: { name: 'app', version: '1.0.0', compiler: specLockedRelease.compiler },
    });
    expect(proofSystem.contractsRuns.map((run) => run.workFolderPath)).toEqual([
      expect.stringMatching(buildStoreWorkFolderPattern('contracts')),
    ]);
  });

  it('refuses a project without a pin', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: answerContracts(emptyContracts),
      projectManifest: { ...specAppManifest, rattle: null },
    });

    const loaded = await loadProjectContracts({ context: project.context, commandText: 'bell diff' });

    expect(getSpecError(loaded).code).toBe('toolchain-not-pinned');
  });

  it('sends the user of a rejected source to the places in it', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: answerContracts(rejectedOutcome) });

    const error = getSpecError(await loadProjectContracts({ context: project.context, commandText: 'bell diff' }));

    expect(error.code).toBe('build-failed');
    expect(error.message).toContain('The compiler rejects the sources of the project:');
    expect(error.fix).toContain('Fix each error at the place it names');
  });

  it('refuses a document above its limit with its size', async () =>
  {
    const text = 'a'.repeat(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES);
    const project = await setUpSpecCompilerProject({
      proofSystem: answerContracts({
        kind: 'loaded',
        functions: [],
        types: [{
          kind: 'enum',
          path: foreignLineSchema.parse('app::Shape'),
          place: { path: foreignLineSchema.parse('src/lib.rt'), line: 1, column: 1 },
          docComment: foreignTextSchema.parse(text),
          generics: [],
          ghostFields: [],
          model: null,
          variants: [],
        }],
      }),
    });

    const error = getSpecError(await loadProjectContracts({ context: project.context, commandText: 'bell diff' }));

    expect(error.code).toBe('build-failed');
    expect(error.message).toMatch(
      /^The contracts of app 1\.0\.0 take 4,19\d,\d{3} bytes, and bell reads at most 4,194,304\.$/u,
    );
  });

  it('answers project-busy while another run holds the work folder', async () =>
  {
    const waiting = { context: null as CommandContext | null };
    const proofSystem = createSpecProofSystem({
      loadContracts: async () =>
      {
        const { context } = waiting;

        if (context === null)
        {
          throw new Error('The spec set no context.');
        }

        const second = await loadProjectContracts({ context: context, commandText: 'bell diff' });

        return second.success ? { success: true, value: emptyContracts } : second;
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    waiting.context = project.context;

    const loaded = await loadProjectContracts({ context: project.context, commandText: 'bell diff' });

    expect(getSpecError(loaded).code).toBe('project-busy');
  });
});
