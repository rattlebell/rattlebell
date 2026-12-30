import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { SpecMachine } from '../testing/locked-project.ts';
import type { FetchResult } from './fetch.ts';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';
import { buildCompilerArchivePath } from '@rattlebell/contract/registry-layout';

import { saveManifest } from '../lib/project.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_CONTAINER_HOST, SPEC_MAC_HOST } from '../testing/command-context.ts';
import {
  SPEC_COMPILER_TEXT,
  specListedMacBuild,
  specListedRelease,
  specLockedMacBuild,
  specLockedRelease,
} from '../testing/compiler-release.ts';
import { createSpecDocker, loadSpecDockerCalls } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  createSpecCheckout,
  createSpecMachine,
  lockSpecMacToolchain,
  serveSpecLockedApp,
  specLockedAppManifest,
} from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import {
  buildSpecDocumentRoute,
  serveSpecPackage,
  serveSpecToolchainList,
  SPEC_TOOLCHAIN_LIST_ROUTE,
} from '../testing/served-answers.ts';
import { compilerImage } from '../toolchain/compiler-image.ts';
import { fetchCommand } from './fetch.ts';
import { installCommand } from './install.ts';

const NOT_FOUND: BellError = { code: 'not-found', message: 'There is no package geometry.', fix: 'Check the name.' };

const waivingManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  unsafeDependencies: { geometry: '^1.0.0' },
  rattle: SPEC_PIN,
});

const runFetch = (
  context: CommandContext,
  isBuildOnly = false,
  target: string | null = null,
): Promise<BellResult<FetchResult>> =>
{
  return fetchCommand.run({
    options: { 'packages-only': false, 'build-only': isBuildOnly, target: target },
    positionals: [],
  }, context);
};

const runFetchOn = (
  machine: SpecMachine,
  isBuildOnly = false,
  target: string | null = null,
): Promise<BellResult<FetchResult>> =>
{
  return runFetch(machine.buildContext({ isOffline: false }), isBuildOnly, target);
};

const archivePaths = [specListedRelease, specListedMacBuild].flatMap((toolchain) =>
{
  const { build, proofKit } = getCompilerArchives(toolchain);

  return [build, ...(proofKit === null ? [] : [proofKit])].map(buildCompilerArchivePath);
});

const listArchiveRequests = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path).filter((path) => archivePaths.includes(path));
};

const countToolchainLists = (): number =>
{
  return fakeRegistry.requests.filter((request) => `${request.method} ${request.path}` === SPEC_TOOLCHAIN_LIST_ROUTE)
    .length;
};

const pullsImageScript = '[ "$1" = pull ] || [ "$1" = run ]';

describe('fetchCommand', () =>
{
  beforeEach(() =>
  {
    serveSpecLockedApp();
  });

  it('fetches only the packages for a frozen offline install even with two locked builds and no Docker', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout({ host: SPEC_CONTAINER_HOST, env: { PATH: '/nowhere' } });
    await lockSpecMacToolchain(folderPath);
    fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [UNREACHABLE_ANSWER]);
    const before = await readdir(folderPath, { recursive: true });
    const lockfile = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');
    const input = {
      options: { 'packages-only': true, 'build-only': false, 'target': null },
      positionals: [],
    };
    const fetched = getSpecValue(await fetchCommand.run(input, machine.buildContext({ isOffline: false })));

    expect(fetched).toMatchObject({
      isPackagesOnly: true,
      downloaded: ['geometry', 'shapes'],
      toolchain: null,
      macToolchain: null,
      image: null,
    });
    expect(fetched).not.toHaveProperty('target');
    expect(fetched).not.toHaveProperty('isBuildOnly');
    expect(drawSpecResult(fetchCommand, fetched).plain).toContain('bell install --offline --frozen-lockfile');
    expect(drawSpecResult(fetchCommand, fetched).person).not.toContain('pins no toolchain');
    expect(getSpecValue(await fetchCommand.run(input, machine.buildContext({ isOffline: false }))).downloaded).toEqual(
      [],
    );
    expect(countToolchainLists()).toBe(0);
    expect(listArchiveRequests()).toEqual([]);
    expect(await readdir(folderPath, { recursive: true })).toEqual(before);
    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfile);

    fakeRegistry.requests.splice(0);
    getSpecValue(
      await installCommand.run(
        { options: { 'frozen-lockfile': true }, positionals: [] },
        machine.buildContext({ isOffline: true }),
      ),
    );
    expect(fakeRegistry.requests).toEqual([]);
    expect(getSpecError(await runFetchOn(machine)).code).toBe('registry-unreachable');
  });

  it.each([
    { target: 'x86_64-linux', build: false },
    { target: 'aarch64-darwin', build: false },
    { target: null, build: true },
  ])(
    'refuses a compiler option next to --packages-only before a request ($target, $build)',
    async ({ target, build }) =>
    {
      const { machine } = await createSpecCheckout();
      const result = await fetchCommand.run(
        { options: { 'packages-only': true, 'build-only': build, target: target }, positionals: [] },
        machine.buildContext({ isOffline: false }),
      );

      expect(getSpecError(result).code).toBe('invalid-request');
      expect(fakeRegistry.requests).toEqual([]);
    },
  );

  it('fetches the locked Mac build and packages without probing Docker, Python or the Linux compiler', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const { folderPath, machine } = await createSpecCheckout({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    await lockSpecMacToolchain(folderPath);
    const lockfile = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');
    const manifest = await readFile(join(folderPath, 'rattlebell.json'), 'utf8');
    const before = await readdir(folderPath, { recursive: true });

    const fetched = getSpecValue(await runFetchOn(machine, false, 'aarch64-darwin'));

    expect(fetched).toMatchObject({
      target: 'aarch64-darwin',
      downloaded: ['geometry', 'shapes'],
      toolchain: null,
      macToolchain: { toolchain: specLockedMacBuild, installed: true, proofKit: null },
      image: null,
    });
    expect(fetched).not.toHaveProperty('isBuildOnly');
    expect(listArchiveRequests()).toEqual([archivePaths[2]]);
    expect(countToolchainLists()).toBe(1);
    const { plain, person } = drawSpecResult(fetchCommand, fetched);

    expect(plain).toContain('bell build --target aarch64-darwin --offline');
    expect(person).toContain('b build --target aarch64-darwin --offline');

    for (const text of [plain, person])
    {
      expect(text).toContain('for macOS on Apple silicon');
      expect(text).not.toContain('pins no toolchain');
      expect(text).not.toContain('locks no proof kit');
    }

    fakeRegistry.requests.splice(0);
    expect(getSpecValue(await runFetchOn(machine, true, 'aarch64-darwin'))).toMatchObject({
      isBuildOnly: true,
      target: 'aarch64-darwin',
      downloaded: [],
      toolchain: null,
      macToolchain: { installed: false },
      image: null,
    });
    expect(listArchiveRequests()).toEqual([]);
    expect(countToolchainLists()).toBe(1);
    expect(await readdir(docker.folderPath)).not.toContain('calls');
    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfile);
    expect(await readFile(join(folderPath, 'rattlebell.json'), 'utf8')).toBe(manifest);
    expect(await readdir(folderPath, { recursive: true })).toEqual(before);
  });

  it('can stage the Mac build on Linux without downloading the Linux archives', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    await lockSpecMacToolchain(folderPath);

    expect(getSpecValue(await runFetchOn(machine, false, 'aarch64-darwin'))).toMatchObject({
      toolchain: null,
      macToolchain: { toolchain: specLockedMacBuild, installed: true },
      image: null,
    });
    expect(listArchiveRequests()).toEqual([archivePaths[2]]);

    fakeRegistry.requests.splice(0);
    const full = getSpecValue(await runFetchOn(machine));

    expect(full).not.toHaveProperty('target');
    expect(full.downloaded).toEqual([]);
    expect(listArchiveRequests()).toEqual([archivePaths[0], archivePaths[1]]);
  });

  it('keeps the Docker image but leaves out the Mac build for an explicit Linux target', async () =>
  {
    const docker = await createSpecDocker(pullsImageScript);
    const { folderPath, machine } = await createSpecCheckout({
      host: SPEC_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    await lockSpecMacToolchain(folderPath);

    expect(getSpecValue(await runFetchOn(machine, true, 'x86_64-linux'))).toMatchObject({
      target: 'x86_64-linux',
      isBuildOnly: true,
      toolchain: { installed: true, proofKit: null },
      macToolchain: null,
      image: { reference: compilerImage.reference, isPulled: true },
    });
    expect(listArchiveRequests()).toEqual([archivePaths[0]]);
  });

  it('refuses a missing Mac lock before downloading tarballs or toolchains', async () =>
  {
    const { machine } = await createSpecCheckout();

    const error = getSpecError(await runFetchOn(machine, false, 'aarch64-darwin'));

    expect(error.code).toBe('toolchain-not-installed');
    expect(error.fix).toContain('bell toolchain install --target aarch64-darwin');
    expect(error.fix).toContain('bell fetch --target aarch64-darwin');
    expect(fakeRegistry.requests.map((request) => `${request.method} ${request.path}`).toSorted()).toEqual([
      buildSpecDocumentRoute('geometry'),
      buildSpecDocumentRoute('shapes'),
    ]);
  });

  it.each(['aarch64-darwin', 'x86_64-linux'])('requires a pin for an explicit target %s', async (target) =>
  {
    const { machine } = await createSpecCheckout({ manifest: { ...specLockedAppManifest, rattle: null } });

    expect(getSpecError(await runFetchOn(machine, false, target)).code).toBe('toolchain-not-pinned');
    expect(listArchiveRequests()).toEqual([]);
  });

  it('rejects an unknown target before making a request', async () =>
  {
    const { machine } = await createSpecCheckout();

    expect(getSpecError(await runFetchOn(machine, false, 'unknown')).code).toBe('invalid-request');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('brings the packages and the whole release, and changes no file of the project', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    const lockfileText = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');

    const fetched = getSpecValue(await runFetchOn(machine));

    expect(fetched).toMatchObject({
      packages: { geometry: { version: '1.0.0' }, shapes: { version: '1.0.0' } },
      downloaded: ['geometry', 'shapes'],
      yanks: { yanked: [], unchecked: [] },
      deprecated: [],
      platform: { unsafe: [] },
      toolchain: { toolchain: specLockedRelease, installed: true, proofKit: { installed: true } },
      macToolchain: null,
      image: null,
    });
    expect(drawSpecResult(fetchCommand, fetched).plain).toBe(`2 packages                         2 downloaded
${SPEC_COMPILER_TEXT}  downloaded
Proof kit                          downloaded
`);
    expect((await readdir(folderPath)).toSorted()).toEqual(['rattlebell.json', 'rattlebell.lock', 'src']);
    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfileText);
  });

  it('fetches just the build for tests, then adds only the proof kit on a regular fetch', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    const lockfile = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');
    const before = await readdir(folderPath, { recursive: true });
    const fetched = getSpecValue(await runFetchOn(machine, true));

    expect(fetched).toMatchObject({
      isBuildOnly: true,
      downloaded: ['geometry', 'shapes'],
      toolchain: {
        toolchain: specLockedRelease,
        installed: true,
        proofKit: null,
      },
    });
    expect(listArchiveRequests()).toEqual([archivePaths[0]]);
    const { person, plain } = drawSpecResult(fetchCommand, fetched);

    for (const text of [person, plain])
    {
      expect(text).toContain('--build-only');
      expect(text).not.toContain('locks no proof kit');
    }

    fakeRegistry.requests.splice(0);
    expect(getSpecValue(await runFetchOn(machine, true))).toMatchObject({
      downloaded: [],
      toolchain: { installed: false, proofKit: null },
    });
    expect(listArchiveRequests()).toEqual([]);

    const full = getSpecValue(await runFetchOn(machine));

    expect(listArchiveRequests()).toEqual([archivePaths[1]]);
    expect(countToolchainLists()).toBe(2);
    expect(full).not.toHaveProperty('isBuildOnly');
    expect(full.toolchain).toMatchObject({ installed: false, proofKit: { installed: true } });

    fakeRegistry.requests.splice(0);
    expect(getSpecValue(await runFetchOn(machine, true)).toolchain?.proofKit).toBeNull();
    expect(getSpecValue(await runFetchOn(machine)).toolchain?.proofKit).toEqual({ installed: false });
    expect(listArchiveRequests()).toEqual([]);
    expect(await readdir(folderPath, { recursive: true })).toEqual(before);
    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfile);
  });

  it('fetches a version an advisory reaches, and warns of it', async () =>
  {
    const advisory = buildSpecVersionAdvisory();
    const { machine } = await createSpecCheckout();

    serveSpecPackage('geometry', { advisories: [advisory] });

    const fetched = getSpecValue(await runFetchOn(machine));

    expect(fetched.downloaded).toEqual(['geometry', 'shapes']);
    expect(fetched.advisories).toEqual({
      affected: [{ name: 'geometry', version: '1.0.0', advisory: advisory }],
      unserved: [],
      fixCommand: 'bell audit --fix --registry https://r.test',
    });
    expect(drawSpecResult(fetchCommand, fetched).plain).toContain(`warning  Reached by a security advisory: 1 package
  geometry 1.0.0: RATTLEBELL-2026-0001 (high), fixed in 1.4.2: A crafted path escapes the folder it is joined to.
`);
  });

  it('can finish with the first toolchain list, then reads it anew on the next fetch', async () =>
  {
    const { machine } = await createSpecCheckout();

    fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [
      buildJsonAnswer(200, { toolchains: [specListedRelease] }),
      UNREACHABLE_ANSWER,
    ]);

    expect(getSpecValue(await runFetchOn(machine)).toolchain).toMatchObject({
      installed: true,
      proofKit: { installed: true },
    });
    expect(countToolchainLists()).toBe(1);
    expect(getSpecError(await runFetchOn(machine)).code).toBe('registry-unreachable');
    expect(countToolchainLists()).toBe(2);
  });

  it('loads the documents and the list alone again, since what they say can change', async () =>
  {
    const { machine } = await createSpecCheckout();

    getSpecValue(await runFetchOn(machine));
    fakeRegistry.requests.splice(0);

    expect(getSpecValue(await runFetchOn(machine))).toMatchObject({
      downloaded: [],
      toolchain: { installed: false, proofKit: { installed: false } },
    });
    expect(fakeRegistry.requests.map((request) => `${request.method} ${request.path}`).toSorted()).toEqual([
      buildSpecDocumentRoute('geometry'),
      buildSpecDocumentRoute('shapes'),
      SPEC_TOOLCHAIN_LIST_ROUTE,
    ]);
  });

  it('ends with lockfile-frozen for a stale lockfile, without a request', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    getSpecValue(
      await saveManifest({
        folderPath: folderPath,
        manifest: buildSpecCrateManifest({ name: 'app', dependencies: { geometry: '^2.0.0' }, rattle: SPEC_PIN }),
      }),
    );

    expect(getSpecError(await runFetchOn(machine)).code).toBe('lockfile-frozen');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('ends with network-required in a run offline, without a look at the project', async () =>
  {
    const machine = await createSpecMachine({ cwd: '/nowhere' });

    expect(getSpecError(await runFetch(machine.buildContext({ isOffline: true }))).code).toBe('network-required');
  });

  it('ends with the error of a document that did not load, also of a package the project waives', async () =>
  {
    const { machine } = await createSpecCheckout({ manifest: waivingManifest });
    fakeRegistry.answerRoute(buildSpecDocumentRoute('geometry'), [UNREACHABLE_ANSWER]);

    expect(getSpecError(await runFetchOn(machine)).code).toBe('registry-unreachable');
    expect(fakeRegistry.requests).toHaveLength(1);
  });

  it('takes it as an answer that the registry does not know a package the project waives', async () =>
  {
    const { machine } = await createSpecCheckout({ manifest: waivingManifest });
    fakeRegistry.answerRoute(buildSpecDocumentRoute('geometry'), [buildJsonAnswer(404, NOT_FOUND)]);

    expect(getSpecValue(await runFetchOn(machine)).yanks.unchecked).toMatchObject([
      { name: 'geometry', error: { code: 'not-found' } },
    ]);
  });

  it('succeeds without a pin, and says what a run offline cannot do', async () =>
  {
    const { machine } = await createSpecCheckout({ manifest: { ...specLockedAppManifest, rattle: null } });

    const fetched = getSpecValue(await runFetchOn(machine));

    expect(fetched).toMatchObject({ toolchain: null, macToolchain: null, image: null });
    expect(listArchiveRequests()).toEqual([]);
    expect(drawSpecResult(fetchCommand, fetched).plain).toContain(
      'rattlebell.json pins no toolchain, so none was loaded',
    );
  });

  it('succeeds without a locked proof kit, and says what a run offline cannot do', async () =>
  {
    serveSpecToolchainList([
      { ...specListedRelease, archives: { ...specListedRelease.archives, proofKit: null } },
    ]);
    const { machine } = await createSpecCheckout();

    const fetched = getSpecValue(await runFetchOn(machine));

    expect(fetched.toolchain).toMatchObject({ installed: true, proofKit: null });
    expect(drawSpecResult(fetchCommand, fetched).plain).toContain(
      'rattlebell.lock locks no proof kit, so none was loaded',
    );
  });

  it('can fetch a locked build when the registry no longer lists its proof kit', async () =>
  {
    const { machine } = await createSpecCheckout();

    serveSpecToolchainList([{ ...specListedRelease, archives: { ...specListedRelease.archives, proofKit: null } }]);

    expect(getSpecValue(await runFetchOn(machine, true)).toolchain).toMatchObject({ installed: true, proofKit: null });
    expect(listArchiveRequests()).toEqual([archivePaths[0]]);
    expect(getSpecError(await runFetchOn(machine)).code).toBe('proof-kit-not-found');
  });

  it('ends with the reason why an answer of the registry could not be saved', async () =>
  {
    const { machine } = await createSpecCheckout();
    const recordFault: BellError = { code: 'file-system-failed', message: 'The disk is full.', fix: 'Free some.' };

    expect(
      getSpecError(
        await runFetch({ ...machine.buildContext({ isOffline: false }), findRecordFault: () => recordFault }),
      ),
    ).toEqual(recordFault);
  });
});

describe('fetchCommand on a machine that runs the compiler in Docker', () =>
{
  beforeEach(() =>
  {
    serveSpecLockedApp();
  });

  it('keeps the Mac build and the compiler image with --build-only', async () =>
  {
    const docker = await createSpecDocker(pullsImageScript);
    const { folderPath, machine } = await createSpecCheckout({
      host: SPEC_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    await lockSpecMacToolchain(folderPath);

    const fetched = getSpecValue(await runFetchOn(machine, true));

    expect(fetched).toMatchObject({
      isBuildOnly: true,
      toolchain: { installed: true, proofKit: null },
      macToolchain: { toolchain: specLockedMacBuild, installed: true, proofKit: null },
      image: { reference: compilerImage.reference, isPulled: true },
    });
    expect(countToolchainLists()).toBe(1);
    expect(listArchiveRequests()).toEqual([archivePaths[2], archivePaths[0]]);
  });

  it('brings the image and, on a Mac, the toolchain for it that the project locks', async () =>
  {
    const docker = await createSpecDocker(pullsImageScript);
    const { folderPath, machine } = await createSpecCheckout({
      host: SPEC_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    await lockSpecMacToolchain(folderPath);

    const fetched = getSpecValue(await runFetchOn(machine));

    expect(fetched).toMatchObject({
      toolchain: { toolchain: specLockedRelease, installed: true, proofKit: { installed: true } },
      macToolchain: { toolchain: specLockedMacBuild, installed: true, proofKit: null },
      image: { reference: compilerImage.reference, isPulled: true },
    });
    expect(countToolchainLists()).toBe(1);
    expect(await loadSpecDockerCalls(docker.callsPath)).toContain(
      `pull --platform linux/amd64 ${compilerImage.reference}`,
    );
    expect(drawSpecResult(fetchCommand, fetched).plain).toBe(
      `2 packages                                                    2 downloaded
${SPEC_COMPILER_TEXT}                             downloaded
Proof kit                                                     downloaded
${SPEC_COMPILER_TEXT} for macOS on Apple silicon  downloaded
Docker image of the compiler                                  pulled
`,
    );
  });

  it('brings no release for an emulation without AVX2, even where Docker holds its image', async () =>
  {
    const docker = await createSpecDocker('echo "x86.cpu_features.features[0x1].active[0x1]=0x9"');
    const { machine } = await createSpecCheckout({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });

    const error = getSpecError(await runFetchOn(machine));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).toContain('bell fetch');
    expect(listArchiveRequests()).toEqual([]);
  });

  it('pulls no image the machine holds and only checks emulation before a download', async () =>
  {
    const docker = await createSpecDocker(`[ "$1" = image ] && exit 0
[ "$1" = run ] || exit 1
echo "x86.cpu_features.features[0x1].active[0x1]=0x218c0329"`);
    const { machine } = await createSpecCheckout({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });

    const fetched = getSpecValue(await runFetchOn(machine));

    expect(fetched).toMatchObject({ macToolchain: null, image: { isPulled: false } });
    getSpecValue(await runFetchOn(machine));
    expect((await loadSpecDockerCalls(docker.callsPath)).map((call) => call.split(' ')[0])).toEqual([
      'version',
      'image',
      'run',
      'version',
      'image',
    ]);
  });

  it.each([
    { title: 'without Docker', loadPath: () => Promise.resolve('/nowhere'), code: 'docker-not-found' },
    {
      title: 'where Docker cannot pull the image',
      loadPath: async () => `${(await createSpecDocker('exit 1')).folderPath}:/usr/bin:/bin`,
      code: 'docker-run-failed',
    },
  ])('ends $title before it downloads the toolchain', async (testCase) =>
  {
    const { machine } = await createSpecCheckout({
      host: SPEC_CONTAINER_HOST,
      env: { PATH: await testCase.loadPath() },
    });

    expect(getSpecError(await runFetchOn(machine)).code).toBe(testCase.code);
    expect(listArchiveRequests()).toEqual([]);
  });

  it('brings a Mac without Docker the toolchain for it, which needs no Docker', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout({ host: SPEC_MAC_HOST, env: { PATH: '/nowhere' } });
    await lockSpecMacToolchain(folderPath);

    expect(getSpecError(await runFetchOn(machine)).code).toBe('docker-not-found');
    expect(listArchiveRequests()).toEqual([buildCompilerArchivePath(getCompilerArchives(specListedMacBuild).build)]);
  });

  it('brings no toolchain for a Mac to another machine', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    await lockSpecMacToolchain(folderPath);

    expect(getSpecValue(await runFetchOn(machine)).macToolchain).toBeNull();
    expect(listArchiveRequests()).toHaveLength(2);
  });
});
