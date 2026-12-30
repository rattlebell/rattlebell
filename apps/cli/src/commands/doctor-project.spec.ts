import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecMachine } from '../testing/locked-project.ts';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { saveManifest } from '../lib/project.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { SPEC_MAC_HOST } from '../testing/command-context.ts';
import { specListedRelease, specLockedMacBuild, specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecDocker, loadSpecDockerCalls } from '../testing/docker.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  createSpecCheckout,
  createSpecMachine,
  serveSpecLockedApp,
  specLockedAppManifest,
} from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { buildSpecDocumentRoute, serveSpecToolchainList } from '../testing/served-answers.ts';
import { compilerImage } from '../toolchain/compiler-image.ts';
import { buildDoctorCommand } from './doctor.ts';
import { fetchCommand } from './fetch.ts';
import { toolchainInstallCommand } from './toolchain.ts';

const doctor = buildDoctorCommand('24.0.0');

const examineProject = async (machine: SpecMachine, isOffline = false, isBuildOnly = false) =>
{
  const context = machine.buildContext({ isOffline: isOffline });
  const result = getSpecValue(
    await doctor.run({ options: { 'project': true, 'build-only': isBuildOnly }, positionals: [] }, context),
  );

  expect(fakeRegistry.requests).toEqual([]);

  return {
    result: result,
    project: result.project,
    exitStatus: doctor.exitStatus?.(result),
    ...drawSpecResult(doctor, result),
    asOf: context.offline?.getOldestLoadTime()?.toISOString(),
  };
};

const fetchOn = async (machine: SpecMachine, isBuildOnly = false) =>
{
  const fetched = getSpecValue(
    await fetchCommand.run(
      { options: { 'build-only': isBuildOnly, target: null }, positionals: [] },
      machine.buildContext({ isOffline: false }),
    ),
  );

  fakeRegistry.requests.splice(0);

  return fetched;
};

describe('bell doctor --project', () =>
{
  beforeEach(serveSpecLockedApp);

  it('lists every missing part at once without asking the registry or writing a file', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    const lockfile = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');
    const before = await readdir(folderPath, { recursive: true });

    const { result, project, exitStatus, plain, person } = await examineProject(machine);

    expect(result.isHealthy).toBe(false);
    expect(exitStatus).toBe(1);
    expect(project).toEqual({
      state: 'problem',
      projectName: 'app',
      registryPackages: 2,
      lockedToolchain: 'proof-kit',
      asOf: null,
      fetchCommand: 'bell fetch --no-offline --registry https://r.test',
      missing: [
        { kind: 'document', name: 'geometry' },
        { kind: 'document', name: 'shapes' },
        { kind: 'tarball', name: 'geometry', version: '1.0.0' },
        { kind: 'tarball', name: 'shapes', version: '1.0.0' },
        { kind: 'toolchain-list' },
        { kind: 'build', compiler: specLockedRelease.compiler },
        { kind: 'proof-kit', compiler: specLockedRelease.compiler },
      ],
    });
    expect(plain).toContain('the document of geometry');
    expect(plain).toContain('the tarball of shapes@1.0.0');
    expect(plain).toContain('bell fetch --no-offline');
    expect(person).toContain('Missing offline files for app');
    expect(person).toContain('the tarball of shapes@1.0.0');
    expect(person).toContain('bell fetch --no-offline');
    expect(await readdir(machine.homeFolderPath)).toEqual([]);
    expect(await readdir(folderPath, { recursive: true })).toEqual(before);
    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfile);
  });

  it('finds the saved answers in either mode and reports a lost tarball by name and version', async () =>
  {
    const { machine } = await createSpecCheckout();
    const fetched = await fetchOn(machine);
    const ready = await examineProject(machine, true);

    expect(ready.result.isHealthy).toBe(true);
    expect(ready.exitStatus).toBe(0);
    expect(ready.asOf).toEqual(expect.any(String));
    expect(ready.project).toMatchObject({ state: 'ok', asOf: ready.asOf, missing: [], fetchCommand: null });
    expect((await examineProject(machine)).project).toEqual(ready.project);
    expect(ready.plain).not.toContain('bell fetch --no-offline');
    expect(ready.person).toContain('The store holds the offline files for app');

    const [first] = listLockedRegistryVersions({ formatVersion: 2, packages: fetched.packages });
    const context = machine.buildContext({ isOffline: false });

    if (first === undefined)
    {
      throw new Error('The checkout lacks its first package.');
    }

    const stored = context.store.getPackageFolderPath(first);

    await rename(stored, `${stored}.aside`);
    expect((await examineProject(machine)).project).toMatchObject({
      state: 'problem',
      missing: [{ kind: 'tarball', name: 'geometry', version: '1.0.0' }],
    });
  });

  it('keeps the machine report when the project is missing or its lockfile no longer fits', async () =>
  {
    const { folderPath, machine } = await createSpecCheckout();
    const outside = await createSpecMachine({ cwd: machine.homeFolderPath });

    expect((await examineProject(outside)).project).toMatchObject({
      state: 'problem',
      error: { code: 'manifest-not-found' },
    });
    getSpecValue(
      await saveManifest({
        folderPath: folderPath,
        manifest: { ...specLockedAppManifest, dependencies: {} },
      }),
    );

    const { result, exitStatus } = await examineProject(machine);

    expect(exitStatus).toBe(1);
    expect(result).toMatchObject({
      isHealthy: false,
      compiler: { state: 'ok' },
      project: { state: 'problem', error: { code: 'lockfile-frozen' } },
    });
  });

  it('warns about an absent pin without asking for archives the project never locked', async () =>
  {
    const { machine } = await createSpecCheckout({ manifest: { ...specLockedAppManifest, rattle: null } });

    await fetchOn(machine);

    const { project, plain, exitStatus } = await examineProject(machine);

    expect(project).toMatchObject({ state: 'ok', lockedToolchain: 'none', missing: [] });
    expect(plain).toContain('pins no toolchain');
    expect(exitStatus).toBe(0);
  });

  it('distinguishes a build without a locked proof kit from a missing kit', async () =>
  {
    serveSpecToolchainList([{ ...specListedRelease, archives: { ...specListedRelease.archives, proofKit: null } }]);

    const { machine } = await createSpecCheckout();

    await fetchOn(machine);

    const { project, plain, exitStatus } = await examineProject(machine);

    expect(project).toMatchObject({ state: 'ok', lockedToolchain: 'build', missing: [] });
    expect(plain).toContain('locks no proof kit');
    expect(exitStatus).toBe(0);

    const build = await examineProject(machine, true, true);

    expect(build.project).toMatchObject({ state: 'ok', lockedToolchain: 'build', isBuildOnly: true, missing: [] });
    expect(build.plain).toContain('--build-only');
  });

  it('can check just the files of an offline build and suggest the matching fetch', async () =>
  {
    const { machine } = await createSpecCheckout();

    const before = await examineProject(machine, true, true);

    expect(before.project).toMatchObject({
      state: 'problem',
      lockedToolchain: 'proof-kit',
      isBuildOnly: true,
      fetchCommand: 'bell fetch --no-offline --build-only --registry https://r.test',
      missing: [
        { kind: 'document', name: 'geometry' },
        { kind: 'document', name: 'shapes' },
        { kind: 'tarball', name: 'geometry' },
        { kind: 'tarball', name: 'shapes' },
        { kind: 'toolchain-list' },
        { kind: 'build', compiler: specLockedRelease.compiler },
      ],
    });
    expect(before.exitStatus).toBe(1);

    await fetchOn(machine, true);
    const after = await examineProject(machine, false, true);

    expect(after.project).toMatchObject({
      state: 'ok',
      isBuildOnly: true,
      lockedToolchain: 'proof-kit',
      fetchCommand: null,
      missing: [],
    });
    expect(after.exitStatus).toBe(0);
    expect(after.plain).toContain('offline build files');
    expect(after.person).toContain('--build-only');

    const regular = await examineProject(machine);

    expect(regular.exitStatus).toBe(1);
    expect(regular.project).not.toHaveProperty('isBuildOnly');
    expect(regular.project).toMatchObject({
      missing: [{ kind: 'proof-kit', compiler: specLockedRelease.compiler }],
      fetchCommand: 'bell fetch --no-offline --registry https://r.test',
    });
  });

  it('requires --project to restrict the check to builds', async () =>
  {
    const { machine } = await createSpecCheckout();
    const result = await doctor.run(
      { options: { 'project': false, 'build-only': true }, positionals: [] },
      machine.buildContext({ isOffline: false }),
    );

    expect(result).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('asks only for the proof kit where the store still holds the build', async () =>
  {
    const { machine } = await createSpecCheckout();
    const release = machine.buildContext({ isOffline: false }).compilers.getFolderPath(specLockedRelease);

    await fetchOn(machine);
    await rename(release, `${release}.aside`);
    expect((await examineProject(machine)).project).toMatchObject({
      state: 'problem',
      missing: [{ kind: 'proof-kit', compiler: specLockedRelease.compiler }],
    });
  });

  it('counts a stored negative answer for a waived package just as fetch does', async () =>
  {
    const { machine } = await createSpecCheckout({
      manifest: buildSpecCrateManifest({ name: 'app', unsafeDependencies: { geometry: '^1.0.0' } }),
    });

    fakeRegistry.answerRoute(buildSpecDocumentRoute('geometry'), [
      buildJsonAnswer(404, { code: 'not-found', message: 'No geometry.', fix: 'Check the name.' }),
    ]);
    await fetchOn(machine);
    expect((await examineProject(machine)).project).toMatchObject({ state: 'ok', missing: [] });
  });

  it('checks both locked targets and inspects the image on Apple silicon without pulling or running it', async () =>
  {
    const docker = await createSpecDocker('exit 1');
    const { folderPath, machine } = await createSpecCheckout({
      host: SPEC_MAC_HOST,
      env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
    });
    const otherMachine = await createSpecMachine({ cwd: folderPath });

    getSpecValue(
      await toolchainInstallCommand.run(
        { options: { 'target': 'aarch64-darwin', 'proof-kit': false, 'frozen-lockfile': null }, positionals: [] },
        otherMachine.buildContext({ isOffline: false }),
      ),
    );
    fakeRegistry.requests.splice(0);

    const { project } = await examineProject(machine);
    const missing = project !== undefined && 'missing' in project ? project.missing : [];

    expect(missing).toEqual(
      expect.arrayContaining([
        { kind: 'build', compiler: specLockedRelease.compiler },
        { kind: 'build', compiler: specLockedMacBuild.compiler },
        { kind: 'image', reference: compilerImage.reference },
      ]),
    );
    expect((await loadSpecDockerCalls(docker.callsPath)).map((call) => call.split(' ')[0])).toEqual([
      'version',
      'image',
    ]);
  });
});
