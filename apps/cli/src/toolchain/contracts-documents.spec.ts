import { dirname } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { PackageName } from '@rattlebell/contract/names';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';
import type { ContractsOutcome } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { VersionsComparison } from '../resolve/contracts/versions-comparison.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { VersionFixes } from '../resolve/version-fixes.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { buildSpecEnum } from '@rattlebell/contract/contracts-document.fixtures';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { buildSpecAcceptedCheck, specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { buildNotStoredError } from '../lib/offline.ts';
import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST, SPEC_UNSUPPORTED_HOST, SPEC_WINDOWS_HOST } from '../testing/command-context.ts';
import {
  SPEC_COMPILER_TEXT,
  specListedMacBuild,
  specListedRelease,
  specListedTestingRelease,
  specLockedRelease,
} from '../testing/compiler-release.ts';
import { buildSpecContractsDocument, buildSpecContractsRoute, serveSpecContracts } from '../testing/contracts.ts';
import { toSpecName } from '../testing/dependency-commands.ts';
import { createSpecDocker } from '../testing/docker.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppManifest,
  specPulledAppLockfile,
} from '../testing/project-crates.ts';
import {
  buildStoreWorkFolderPattern,
  createSpecProofSystem,
  setUpSpecCompilerProject,
} from '../testing/proof-system.ts';
import { SPEC_YANK, SPEC_YOUNG_FIELDS } from '../testing/published-programs.ts';
import { listLeftWorkFolders, serveSpecVersion } from '../testing/resolved-packages.ts';
import {
  buildSpecDocumentRoute,
  serveSpecArchives,
  serveSpecToolchainList,
  serveSpecVersions,
} from '../testing/served-answers.ts';
import { specEmptyContracts } from '../testing/version-prover.ts';
import { loadContractsComparison, loadProjectContracts, loadVersionContracts } from './contracts-documents.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const answerContracts = (outcome: ContractsOutcome): SpecProofSystem =>
{
  return createSpecProofSystem({ loadContracts: () => Promise.resolve({ success: true, value: outcome }) });
};

const rejectedOutcome: ContractsOutcome = buildSpecSourcesRejected({
  crateName: 'json',
  message: 'nothing named `acme__http___codec` is in scope\u001b[2J',
  place: { path: 'src/\u202elib.rt', line: 3, column: 7 },
  unknownInternalCrateName: 'acme__http___codec',
}).value;

const httpIdentity = { name: 'acme__http', version: '1.0.0' };

const HTTP_CONTRACTS_ROUTE = buildSpecContractsRoute(httpIdentity.name, httpIdentity.version);

type SpecPublishedFields = {
  httpFields?: Partial<SpecPackageVersionParams>;
  jsonFields?: Partial<SpecPackageVersionParams>;
  // Of the programs @acme/http holds beside its library.
  programNames?: string[];
};

// @acme/http 1.0.0, a library proved with json 1.0.0, whose contracts the registry does not hold.
const serveSpecPublished = (fields: SpecPublishedFields): void =>
{
  const json = serveSpecVersion({ name: 'json', rootFilePath: 'src/lib.rt' });
  const http = serveSpecVersion({
    name: 'acme__http',
    rootFilePath: 'src/lib.rt',
    dependencies: { json: '^1.0.0' },
    programNames: fields.programNames ?? [],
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
    proofSystem: params.proofSystem ?? answerContracts(specEmptyContracts),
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
  options: {
    version?: string;
    toolchains?: BellResult<ListedToolchain[]>;
    isInterrupted?: () => boolean;
  } = {},
): Promise<BellResult<LoadedContracts>> =>
{
  return loadVersionContracts({
    isInterrupted: options.isInterrupted ?? (() => false),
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

const notFoundAnswer = buildJsonAnswer(404, { code: 'not-found', message: 'No such route.', fix: 'Name another.' });

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('loadVersionContracts of the registry', () =>
{
  it('answers the document of the registry without its state, and asks for nothing else', async () =>
  {
    const builtDocument = buildSpecContractsDocument(httpIdentity);
    const document: ContractsDocument = {
      ...builtDocument,
      functions: builtDocument.functions.map((entry) =>
      {
        return { ...entry, findings: [{ claim: 'terminates', state: 'proved' }] };
      }),
    };
    serveSpecContracts(httpIdentity, document);
    const machine = await createSpecContractsMachine();

    expect(getSpecValue(await loadSpecVersion(machine.context))).toEqual({ origin: 'registry', document: document });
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
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [answer]);
    const machine = await createSpecContractsMachine();

    expect(getSpecValue(await loadSpecVersion(machine.context)).origin).toBe('version-build');
  });

  it.each<{ code: string; answer: FakeRegistryAnswer; }>([
    { code: 'registry-unreachable', answer: UNREACHABLE_ANSWER },
    {
      code: 'rate-limited',
      answer: buildJsonAnswer(429, { code: 'rate-limited', message: 'Slow.', fix: 'Wait.' }),
    },
  ])('ends with the error $code, and builds nothing', async ({ code, answer }) =>
  {
    serveSpecPublished({});
    fakeRegistry.answerRoute(HTTP_CONTRACTS_ROUTE, [answer]);
    const machine = await createSpecContractsMachine();

    expect(getSpecError(await loadSpecVersion(machine.context)).code).toBe(code);
    expect(machine.proofSystem.starts).toEqual([]);
  });

  it('asks the registry for no contracts offline', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();
    getSpecValue(await loadSpecVersion(machine.context));
    fakeRegistry.requests.splice(0);

    getSpecValue(await loadSpecVersion(toOfflineContext(machine.context)));

    expect(fakeRegistry.requests.map((request) => `${request.method} ${request.path}`)).not.toContain(
      HTTP_CONTRACTS_ROUTE,
    );
  });
});

describe('loadVersionContracts of a build on this machine', () =>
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

  it('hands the interrupt check of the caller to the proof system', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();

    getSpecValue(await loadSpecVersion(machine.context, { isInterrupted: () => true }));

    expect(machine.proofSystem.contractsRuns.map((run) => run.isInterrupted?.())).toEqual([true]);
  });

  it('downloads nothing again for a second call, also offline', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();
    const first = getSpecValue(await loadSpecVersion(machine.context));
    const downloadPaths = listDownloadPaths();

    // Both tarballs and the build of the toolchain, without its proof kit.
    expect(downloadPaths).toHaveLength(3);
    expect(getSpecValue(await loadSpecVersion(machine.context))).toEqual(first);
    expect(getSpecValue(await loadSpecVersion(toOfflineContext(machine.context)))).toEqual(first);
    expect(listDownloadPaths()).toEqual(downloadPaths);
  });

  it('takes the newest toolchain where the registry lists none of that compiler, and names it', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedTestingRelease);
    const machine = await createSpecContractsMachine();

    const loaded = getSpecValue(
      await loadSpecVersion(machine.context, {
        toolchains: { success: true, value: [specListedMacBuild, specListedTestingRelease] },
      }),
    );

    expect(loaded.document.compiler).toEqual(specListedTestingRelease.compiler);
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
    fakeRegistry.answerRoute(buildSpecContractsRoute('acme__http', '1.2.0'), [notFoundAnswer]);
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

  it('passes on an error of the registry', async () =>
  {
    serveSpecPublished({});
    fakeRegistry.answerRoute(buildSpecDocumentRoute('acme__http'), [UNREACHABLE_ANSWER]);
    const machine = await createSpecContractsMachine();

    expect(getSpecError(await loadSpecVersion(machine.context)).code).toBe('registry-unreachable');
  });

  it('reports the question to the registry and the build as two steps', async () =>
  {
    serveSpecPublished({});
    serveSpecToolchain(specListedRelease);
    const { context } = await createSpecContractsMachine();
    const labels: string[] = [];

    getSpecValue(
      await loadSpecVersion({
        ...context,
        report: (event) =>
        {
          if (event.kind === 'activity')
          {
            labels.push(event.label);
          }
        },
      }),
    );

    expect(labels.at(0)).toBe('Asking the registry for the contracts of @acme/http 1.0.0');
    expect(labels.at(-1)).toBe('Reading the contracts of @acme/http 1.0.0');
  });

  it('hands over no program of the package', async () =>
  {
    serveSpecPublished({ programNames: ['serve'] });
    serveSpecToolchain(specListedRelease);
    const machine = await createSpecContractsMachine();

    getSpecValue(await loadSpecVersion(machine.context));

    expect(machine.proofSystem.contractsRuns[0]?.project.programs).toEqual({ found: [], faults: [] });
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

  it.each([SPEC_CONTAINER_HOST, SPEC_WINDOWS_HOST])(
    'finds Docker outside a project on $platform before the first install',
    async (host) =>
    {
      serveSpecPublished({});
      serveSpecToolchain(specListedRelease);
      const docker = await createSpecDocker('exit 0');
      const machine = await createSpecContractsMachine({
        host: host,
        env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
      });

      getSpecValue(await loadSpecVersion(machine.context));

      expect(machine.proofSystem.starts).toMatchObject([{ route: { kind: 'container' } }]);
    },
  );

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
    expect(error).not.toHaveProperty('rejectedSources');
    expect(error.message).toContain('The compiler rejects the source of @acme/http 1.0.0 or of a package below it:');
    expect(error.message).toContain('json src/');
    expect(error.message).not.toMatch(/[\u001b\u202e]/u);
    expect(error.fix).toContain('The crate acme__http___codec is internal to @acme/http');
    expect(error.fix).toContain('Leave the source, or read the contracts in the source of this one');
    expect(await listLeftWorkFolders(machine.context.store)).toEqual([]);
  });
});

describe('loadContractsComparison', () =>
{
  type SpecSide = 'before' | 'after';

  const loadSpecComparison = async (
    failingSide: SpecSide | null,
  ): Promise<{ outcome: BellResult<VersionsComparison>; loadedSides: SpecSide[]; }> =>
  {
    const loadedSides: SpecSide[] = [];
    const loadSide = (side: SpecSide, contracts: LoadedContracts): Promise<BellResult<LoadedContracts>> =>
    {
      loadedSides.push(side);

      return Promise.resolve(
        side === failingSide
          ? { success: false, error: { code: 'build-failed', message: `No ${side}.`, fix: 'Mend it.' } }
          : { success: true, value: contracts },
      );
    };
    const beforeDocument = buildSpecContractsDocument({ name: 'json', version: '1.0.0' });
    const afterDocument = buildSpecContractsDocument({ name: 'json', version: '1.1.0' });

    const outcome = await loadContractsComparison({
      loadBefore: () => loadSide('before', { origin: 'registry', document: beforeDocument }),
      loadAfter: () => loadSide('after', { origin: 'project-build', document: afterDocument }),
    });

    return { outcome: outcome, loadedSides: loadedSides };
  };

  it('loads the later side first, and names both versions beside what changed', async () =>
  {
    const { outcome, loadedSides } = await loadSpecComparison(null);

    expect(loadedSides).toEqual(['after', 'before']);
    expect(getSpecValue(outcome)).toEqual({
      before: { version: '1.0.0', compiler: specCompiler, origin: 'registry' },
      after: { version: '1.1.0', compiler: specCompiler, origin: 'project-build' },
      changes: [],
      unchangedFunctionCount: 1,
      unchangedTypeCount: 0,
    });
  });

  it.each<{ failingSide: SpecSide; loadedSides: SpecSide[]; }>([
    { failingSide: 'after', loadedSides: ['after'] },
    { failingSide: 'before', loadedSides: ['after', 'before'] },
  ])('passes on the error of the side $failingSide', async (testCase) =>
  {
    const { outcome, loadedSides } = await loadSpecComparison(testCase.failingSide);

    expect(getSpecError(outcome).message).toBe(`No ${testCase.failingSide}.`);
    expect(loadedSides).toEqual(testCase.loadedSides);
  });
});

// null for the project itself.
const loadSpecProject = (
  context: CommandContext,
  crateName: PackageName | null = null,
): Promise<BellResult<LoadedContracts>> =>
{
  return loadProjectContracts({
    context: context,
    commandText: 'bell diff',
    crateName: crateName,
    workFolderName: crateName === null ? 'contracts' : `dependency-docs/${crateName}`,
  });
};

describe('loadProjectContracts', () =>
{
  it('builds the document of the project in its kept work folder, with the toolchain it pins', async () =>
  {
    const proofSystem = answerContracts(specEmptyContracts);
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });

    const loaded = getSpecValue(await loadSpecProject(project.context));

    expect(loaded).toMatchObject({
      origin: 'project-build',
      document: { name: 'app', version: '1.0.0', compiler: specLockedRelease.compiler },
    });
    expect(proofSystem.contractsRuns.map((run) => run.workFolderPath)).toEqual([
      expect.stringMatching(buildStoreWorkFolderPattern('contracts')),
    ]);
  });

  it('hands over the internal crates alone that the main crate uses', async () =>
  {
    const proofSystem = answerContracts(specEmptyContracts);
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    await writeFolderFiles(project.projectFolderPath, {
      'src/main.rt': 'use app___codec::decode;\n\nfn main() {}\n',
      'crates/codec/src/lib.rt': '',
      'crates/spare/src/lib.rt': '',
    });

    getSpecValue(await loadSpecProject(project.context));

    const rootCrate = proofSystem.contractsRuns[0]?.project.crates.at(-1);

    expect(rootCrate?.internalCrates.found.map((entry) => entry.name)).toEqual(['app___codec']);
  });

  it('says of an internal crate the run left out that the package has it, where a macro names it', async () =>
  {
    const outcome = buildSpecSourcesRejected({
      crateName: 'app',
      message: 'nothing named `app___spare` is in scope',
      unknownInternalCrateName: 'app___spare',
    });
    const project = await setUpSpecCompilerProject({ proofSystem: answerContracts(outcome.value) });
    await writeFolderFiles(project.projectFolderPath, { 'crates/spare/src/lib.rt': '' });

    const error = getSpecError(await loadSpecProject(project.context));

    expect(error.fix).toContain('app has the internal crate app___spare, and only');
  });

  it('refuses a project without a pin', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: answerContracts(specEmptyContracts),
      projectManifest: { ...specAppManifest, rattle: null },
    });

    expect(getSpecError(await loadSpecProject(project.context)).code).toBe('toolchain-not-pinned');
  });

  it('sends the user of a rejected source to the places in it', async () =>
  {
    const project = await setUpSpecCompilerProject({ proofSystem: answerContracts(rejectedOutcome) });

    const error = getSpecError(await loadSpecProject(project.context));

    expect(error.code).toBe('build-failed');
    expect(error).toMatchObject({
      rejectedSources: {
        projectName: 'app',
        projectFolder: project.projectFolderPath,
        errors: [{ crateName: 'json', place: { line: 3, column: 7 } }],
      },
    });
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
        types: [buildSpecEnum({ path: 'app::Shape', docComment: text })],
      }),
    });

    const error = getSpecError(await loadSpecProject(project.context));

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

        const second = await loadSpecProject(context);

        return second.success ? { success: true, value: specEmptyContracts } : second;
      },
    });
    const project = await setUpSpecCompilerProject({ proofSystem: proofSystem });
    waiting.context = project.context;

    expect(getSpecError(await loadSpecProject(project.context)).code).toBe('project-busy');
  });
});

// app depends on @acme/http of the registry and on the folder shapes below it, and both need numbers.
const setUpSpecDependencies = (proofSystem: SpecProofSystem): Promise<SpecCompilerProject> =>
{
  return setUpSpecCompilerProject({
    proofSystem: proofSystem,
    projectManifest: buildSpecCrateManifest({
      name: 'app',
      root: 'src/main.rt',
      dependencies: { acme__http: '^1.0.0', shapes: { path: './shapes' } },
      rattle: specAppManifest.rattle ?? null,
    }),
    lockfile: buildSpecAppLockfile({
      acme__http: buildSpecRegistryEntry(['numbers'], '1.2.0'),
      numbers: buildSpecRegistryEntry([]),
      shapes: { source: 'path', path: 'shapes', dependencies: ['numbers'] },
    }),
    crateManifests: {
      acme__http: buildSpecCrateManifest({
        name: 'acme__http',
        version: '1.2.0',
        dependencies: { numbers: '^1.0.0' },
      }),
      numbers: buildSpecCrateManifest({ name: 'numbers' }),
      shapes: buildSpecCrateManifest({ name: 'shapes', version: '0.1.0', dependencies: { numbers: '^1.0.0' } }),
    },
  });
};

describe('loadProjectContracts of a crate below the project', () =>
{
  it.each([
    { title: 'a package of the registry', name: 'acme__http', version: '1.2.0', below: ['numbers'] },
    { title: 'a path dependency', name: 'shapes', version: '0.1.0', below: ['numbers'] },
    { title: 'a package below a dependency', name: 'numbers', version: '1.0.0', below: [] },
  ])('reads $title through its link, with the toolchain the project pins', async (testCase) =>
  {
    const proofSystem = answerContracts(specEmptyContracts);
    const project = await setUpSpecDependencies(proofSystem);
    const name = toSpecName(testCase.name);

    expect(getSpecValue(await loadSpecProject(project.context, name))).toMatchObject({
      origin: 'project-build',
      document: { name: testCase.name, version: testCase.version, compiler: specLockedRelease.compiler },
    });

    const [run] = proofSystem.contractsRuns;

    expect(run?.project.crates.map((crate) => crate.name)).toEqual([...testCase.below, testCase.name]);
    expect(run?.project.crates.at(-1)?.folderPath).toBe(buildCrateLinkFolderPath(project.projectFolderPath, name));
    expect(run?.project.programs).toEqual({ found: [], faults: [] });
  });

  it('sends the user of a rejected source to another version, or to the place in a path dependency', async () =>
  {
    const project = await setUpSpecDependencies(answerContracts(rejectedOutcome));

    const error = getSpecError(await loadSpecProject(project.context, toSpecName('acme__http')));

    expect(error.code).toBe('build-failed');
    expect(error).not.toHaveProperty('rejectedSources');
    expect(error.message).toContain('The compiler rejects the source of @acme/http 1.2.0 or of a package below it:');
    expect(error.fix).toContain(
      'Install another version of the package each error names, or, where that one is a path dependency, fix the error at its place, then run `bell diff` again.',
    );
  });

  it('answers not-installed after a pull that moved the version', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: answerContracts(specEmptyContracts),
      installedLockfile: specPulledAppLockfile,
    });

    expect(getSpecError(await loadSpecProject(project.context, toSpecName('geometry'))).code).toBe('not-installed');
  });
});
