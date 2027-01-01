import { chmod, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { buildBytesAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildCiTarballPath, buildTarballPath } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecMachine } from '../testing/locked-project.ts';

import { deleteFolderTree } from '../lib/file-system.ts';
import { STORE_FOLDER_NAME } from '../lib/store.ts';
import { getSpecRunError, getSpecRunResult } from '../testing/bell-run.ts';
import { runSpecBellWith } from '../testing/command-run.ts';
import { createSpecMachine, createSpecProjectFolder } from '../testing/locked-project.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import {
  buildSpecErrorAnswer,
  buildSpecMemberDocumentPath,
  buildSpecMemberTarballPath,
  buildSpecStoredTarballPath,
  findSpecSecretPaths,
  findSpecSecrets,
  listSpecPublicRequests,
  listSpecRequestedPaths,
  serveSpecMemberScopes,
  serveSpecNoMemberPackage,
  serveSpecNoPublicPackage,
  serveSpecPrivateReleases,
  SPEC_LOGIN_TOKEN,
  SPEC_MEMBER_SCOPES_PATH,
  SPEC_MEMBER_SCOPES_ROUTE,
  SPEC_READ_TOKEN,
} from '../testing/private-packages.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { buildSpecDocumentRoute, serveSpecPackage } from '../testing/served-answers.ts';
import { buildSpecReleaseTarball } from '../testing/tarballs.ts';

const jsonName = packageNameSchema.parse('json');
const httpName = packageNameSchema.parse('acme__http');
const firstVersion = versionSchema.parse('1.0.0');

const SECRET_FILE_ROUTE = `GET ${buildSpecStoredTarballPath('acme__secret', '1.0.0')}`;

const manifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { acme__http: '^1.0.0', acme__secret: '^1.0.0', json: '^1.0.0' },
});

type SpecPrivateRun = {
  token?: string | null;
  env?: Record<string, string>;
};

type SpecProject = {
  folderPath: string;
  machine: SpecMachine;
  storeFolderPath: string;
  // Logged in as a member of the scope, but for what a case states. Holds that nothing the run said holds a secret, and
  // that it asked no public route for the private package.
  bell: (argv: string[], run?: SpecPrivateRun) => Promise<SpecBellRun>;
};

const openMachine = async (folderPath: string): Promise<SpecProject> =>
{
  const machine = await createSpecMachine({ cwd: folderPath });

  return {
    folderPath: folderPath,
    machine: machine,
    storeFolderPath: join(machine.homeFolderPath, STORE_FOLDER_NAME),
    bell: async (argv, run = {}) =>
    {
      const { token = SPEC_LOGIN_TOKEN, env = {} } = run;
      const answer = await runSpecBellWith((start) =>
      {
        return machine.buildContext({ isOffline: start.isOffline, token: token, env: env, report: start.report });
      }, argv);

      expect(findSpecSecrets(answer.stdout + answer.stderr)).toEqual([]);

      return answer;
    },
  };
};

const createProject = async (): Promise<SpecProject> =>
{
  return openMachine(await createSpecProjectFolder(manifest));
};

// The project with its lockfile and without links, as a checkout has it, on a machine with an empty store.
const createLockedProject = async (): Promise<SpecProject> =>
{
  const { folderPath, bell } = await createProject();

  expect((await bell(['install'])).exitStatus).toBe(0);
  await rm(join(folderPath, '.rattlebell'), { recursive: true });
  fakeRegistry.requests.splice(0);

  return openMachine(folderPath);
};

const loadLinkedSource = (project: SpecProject, name: string): Promise<string> =>
{
  return readFile(join(project.folderPath, '.rattlebell/crates', name, 'src/lib.rt'), 'utf8');
};

const expectNoSecretOnDisk = async (project: SpecProject): Promise<void> =>
{
  expect(await findSpecSecretPaths(project.machine.homeFolderPath)).toEqual([]);
  expect(await findSpecSecretPaths(project.folderPath)).toEqual([]);
};

const expectClosedStore = async (project: SpecProject): Promise<void> =>
{
  if (process.platform !== 'win32')
  {
    expect(await loadPermissionBits(project.storeFolderPath)).toBe(0o700);
  }
};

describe('bell install of a project with private and public packages', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    serveSpecMemberScopes(['acme']);
    serveSpecPackage('json');
    serveSpecPackage('acme__http');
    serveSpecNoMemberPackage('acme__http');
    serveSpecPrivateReleases('acme__secret', [{ version: '1.0.0' }]);
  });

  it('installs both, asks no public route for the private one, closes the store, and writes no secret', async () =>
  {
    const project = await createProject();

    const run = await project.bell(['install', '--json']);

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(await loadLinkedSource(project, 'acme__secret')).toBe('// acme__secret 1.0.0\n');
    expect(await loadLinkedSource(project, 'acme__http')).toBe('pub fn read() {}\n');
    expect(listSpecPublicRequests('acme__secret')).toEqual([]);
    expect(listSpecRequestedPaths().filter((path) => path === SPEC_MEMBER_SCOPES_PATH)).toHaveLength(1);
    await expectClosedStore(project);
    await expectNoSecretOnDisk(project);
  });

  it('installs the lockfile in CI with a read token, and marks the downloads of the public packages alone', async () =>
  {
    for (const name of [jsonName, httpName])
    {
      fakeRegistry.answerRoute(`GET ${buildCiTarballPath(name, firstVersion)}`, [buildBytesAnswer(403, null)]);
    }

    const project = await createLockedProject();

    const run = await project.bell(['install', '--frozen-lockfile'], {
      token: null,
      env: { CI: 'true', RATTLEBELL_READ_TOKEN: SPEC_READ_TOKEN },
    });

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(await loadLinkedSource(project, 'acme__secret')).toBe('// acme__secret 1.0.0\n');
    expect(listSpecRequestedPaths()).toEqual(expect.arrayContaining([
      buildCiTarballPath(httpName, firstVersion),
      buildTarballPath(httpName, firstVersion),
    ]));
    expect(listSpecRequestedPaths().filter((path) => path.startsWith('/private-files/'))).toHaveLength(1);
    expect(listSpecPublicRequests('acme__secret')).toEqual([]);
    // The read token goes to the member routes alone.
    expect(fakeRegistry.requests.map((request) => request.authorization)).toEqual(
      listSpecRequestedPaths().map((path) =>
      {
        return path.startsWith('/api/v1/members/') ? `Bearer ${SPEC_READ_TOKEN}` : null;
      }),
    );
    await expectClosedStore(project);
    await expectNoSecretOnDisk(project);
  });

  it('installs offline what the store holds, logged out too, and sends no request', async () =>
  {
    const project = await createProject();
    expect((await project.bell(['install'])).exitStatus).toBe(0);
    await rm(join(project.folderPath, '.rattlebell'), { recursive: true });
    await rm(join(project.folderPath, 'rattlebell.lock'));
    fakeRegistry.reset();

    const run = await project.bell(['install', '--offline'], { token: null });

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(await loadLinkedSource(project, 'acme__secret')).toBe('// acme__secret 1.0.0\n');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names the login that ran out and the way to the private package, and keeps its saved document', async () =>
  {
    const project = await createProject();
    expect((await project.bell(['install'])).exitStatus).toBe(0);
    await rm(join(project.folderPath, 'rattlebell.lock'));
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [buildSpecErrorAnswer('unauthenticated')]);
    fakeRegistry.requests.splice(0);

    const refused = await project.bell(['install', '--json']);

    expect(getSpecRunError(refused).fix).toContain('RATTLEBELL_READ_TOKEN');
    expect(refused.stderr).toContain('bell login');
    expect(refused.stderr.match(/reads no private packages/gu)).toHaveLength(1);

    const offline = await project.bell(['install', '--offline']);

    expect(offline.exitStatus, offline.stderr).toBe(0);
    await expectNoSecretOnDisk(project);
  });

  it('stops before every request for a package where the registry refuses the read token', async () =>
  {
    const project = await createLockedProject();
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [buildSpecErrorAnswer('unauthenticated')]);

    const run = await project.bell(['install', '--json'], { env: { RATTLEBELL_READ_TOKEN: SPEC_READ_TOKEN } });

    expect(getSpecRunError(run)).toMatchObject({
      code: 'unauthenticated',
      fix: expect.stringContaining('RATTLEBELL_READ_TOKEN') as unknown,
    });
    expect(listSpecPublicRequests('acme__')).toEqual([]);
  });

  describe('beside a public package of the name of the private one', () =>
  {
    beforeEach(() =>
    {
      serveSpecPackage('acme__secret', { version: '1.9.0' });
    });

    it('takes the private one', async () =>
    {
      const project = await createProject();

      expect((await project.bell(['install'])).exitStatus).toBe(0);
      expect(await loadLinkedSource(project, 'acme__secret')).toBe('// acme__secret 1.0.0\n');
      expect(listSpecPublicRequests('acme__secret')).toEqual([]);
    });

    it.each([
      { title: 'refuses it', answer: buildSpecErrorAnswer('internal'), code: 'internal' },
      { title: 'gives no answer', answer: UNREACHABLE_ANSWER, code: 'registry-unreachable' },
    ])('installs nothing where the member route $title', async ({ answer, code }) =>
    {
      const project = await createProject();
      fakeRegistry.answerRoute(`GET ${buildSpecMemberDocumentPath('acme__secret')}`, [answer]);

      const run = await project.bell(['install', '--json']);

      expect(getSpecRunError(run).code).toBe(code);
      expect(listSpecPublicRequests('acme__secret')).toEqual([]);
      expect(await isPathPresent(join(project.folderPath, 'rattlebell.lock'))).toBe(false);
    });

    it('refuses the public bytes for the locked private ones without a login', async () =>
    {
      const project = await createLockedProject();
      serveSpecPackage('acme__secret');

      const run = await project.bell(['install', '--frozen-lockfile', '--json'], { token: null });

      expect(run.exitStatus).toBe(1);
      expect(await isPathPresent(join(project.folderPath, '.rattlebell/crates/acme__secret'))).toBe(false);
    });
  });

  it('asks for one new address where the storage refuses the first', async () =>
  {
    const project = await createLockedProject();
    const { bytes } = buildSpecReleaseTarball('acme__secret', { version: '1.0.0' });
    fakeRegistry.answerRoute(SECRET_FILE_ROUTE, [buildBytesAnswer(403, null), buildBytesAnswer(200, bytes)]);

    const run = await project.bell(['install', '--frozen-lockfile']);

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(listSpecRequestedPaths().filter((path) => path === buildSpecMemberTarballPath('acme__secret', '1.0.0')))
      .toHaveLength(2);
  });

  it('names no signed address where the storage refuses both', async () =>
  {
    const project = await createLockedProject();
    fakeRegistry.answerRoute(SECRET_FILE_ROUTE, [buildBytesAnswer(403, null)]);

    const run = await project.bell(['install', '--frozen-lockfile', '--json']);

    expect(getSpecRunError(run)).toMatchObject({
      code: 'internal',
      message: expect.stringContaining('@acme/secret') as unknown,
    });
    await expectNoSecretOnDisk(project);
  });

  it('brings a missing private package back with store verify, and closes the store it repairs', async () =>
  {
    const project = await createProject();
    expect((await project.bell(['install'])).exitStatus).toBe(0);
    const secretFolderPath = join(project.storeFolderPath, 'acme__secret');
    await chmod(project.storeFolderPath, 0o755);
    await deleteFolderTree(secretFolderPath);

    const run = await project.bell(['store', 'verify', '@acme/secret', '--repair', '--json']);

    expect(getSpecRunResult(run)).toMatchObject({
      packages: [{ name: 'acme__secret', difference: { kind: 'missing', path: null }, repaired: true }],
    });
    expect(await loadLinkedSource(project, 'acme__secret')).toBe('// acme__secret 1.0.0\n');
    await expectClosedStore(project);
    await expectNoSecretOnDisk(project);
  });
});

describe('bell install of a project without private packages', () =>
{
  const publicManifest = buildSpecCrateManifest({
    name: 'app',
    root: 'src/main.rt',
    dependencies: { acme__http: '^1.0.0', json: '^1.0.0' },
  });

  beforeEach(() =>
  {
    fakeRegistry.reset();
    serveSpecPackage('json');
    serveSpecPackage('acme__http');
  });

  it.each([
    { title: 'logged out', run: { token: null }, scopeRequests: [] },
    { title: 'with a login the registry refuses', run: {}, scopeRequests: [SPEC_MEMBER_SCOPES_PATH] },
  ])('leaves the store open and sends the public requests $title', async ({ run, scopeRequests }) =>
  {
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [buildSpecErrorAnswer('unauthenticated')]);
    const project = await openMachine(await createSpecProjectFolder(publicManifest));

    const answer = await project.bell(['install'], run);

    expect(answer.exitStatus, answer.stderr).toBe(0);
    expect(listSpecRequestedPaths().toSorted()).toEqual([
      ...scopeRequests,
      '/api/v1/packages/acme__http/document',
      '/api/v1/packages/json/document',
      buildTarballPath(httpName, firstVersion),
      buildTarballPath(jsonName, firstVersion),
    ].toSorted());

    if (process.platform !== 'win32')
    {
      expect(await loadPermissionBits(project.storeFolderPath)).not.toBe(0o700);
    }
  });

  it('names the way to a private package where a scoped one is missing', async () =>
  {
    serveSpecNoPublicPackage('acme__http');
    const project = await openMachine(await createSpecProjectFolder(publicManifest));

    const run = await project.bell(['install', '--json'], { token: null });

    expect(getSpecRunError(run).fix).toContain('If the package is private');
    expect(listSpecRequestedPaths()).toContain(buildSpecDocumentRoute('acme__http').replace('GET ', ''));
  });
});
