import { lstat, mkdir, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { packageNameSchema } from '@rattlebell/contract/names';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import type { CommandEvent } from '../command.ts';
import type { LinkedProject, PackageStore, RecordName, RemainsFolderName, StoredEntry } from '../lib/store.ts';
import type { StorePruneResult } from './store.ts';

import { saveCrateLinks } from '../lib/links.ts';
import { createPackageStore, isRecordName, isRemainsFolderName } from '../lib/store.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { planStorePrune, storePruneCommand } from './store.ts';

const toRemainsFolderName = (text: string): RemainsFolderName =>
{
  if (!isRemainsFolderName(text))
  {
    throw new Error(`${text} is no remains folder name`);
  }

  return text;
};

const toRecordName = (text: string): RecordName =>
{
  if (!isRecordName(text))
  {
    throw new Error(`${text} is no record name`);
  }

  return text;
};

const jsonName = packageNameSchema.parse('json');
const filePathName = packageNameSchema.parse('file_path');
const scopedName = packageNameSchema.parse('acme__file_path');
const firstVersion = versionSchema.parse('1.0.0');
const secondVersion = versionSchema.parse('2.0.0');
// 43 A are 256 zero bits, so the folder of a version ends in 64 zeros.
const storedIntegrity = integritySchema.parse(`sha256-${'A'.repeat(43)}=`);
const otherIntegrity = integritySchema.parse(`sha256-${'B'.repeat(43)}=`);
const storedFolderSuffix = `+${'0'.repeat(64)}`;
const remainsFolderName = toRemainsFolderName('.prune-0f8fad5b-d9cb-469f-a165-70867728950e');

const reportedEvents: CommandEvent[] = [];

let testFolderPath = '';

beforeEach(async () =>
{
  testFolderPath = await createTemporaryFolder();
  reportedEvents.splice(0);
});

const refuseRequest = (): Promise<Response> =>
{
  throw new Error('Listing or pruning the store sends no request');
};

const listStore = (store: PackageStore, ...args: string[]) =>
{
  const context = buildSpecCommandContextFromFetch({
    cwd: testFolderPath,
    env: {},
    fetch: refuseRequest,
    store: store,
    report: (event) => reportedEvents.push(event),
  });

  return runSpecBellInContext(context, ['store', 'ls', ...args]);
};

const runStorePruneOutcome = async (params: {
  store: PackageStore;
  isDryRun: boolean;
}): Promise<BellResult<StorePruneResult>> =>
{
  const context = buildSpecCommandContextFromFetch({
    cwd: testFolderPath,
    env: {},
    fetch: refuseRequest,
    store: params.store,
    report: (event) =>
    {
      reportedEvents.push(event);
    },
  });

  return storePruneCommand.run({ options: { 'dry-run': params.isDryRun, programs: false }, positionals: [] }, context);
};

const runStorePrune = async (params: {
  store: PackageStore;
  isDryRun: boolean;
}): Promise<StorePruneResult> =>
{
  return getSpecValue(await runStorePruneOutcome(params));
};

// A version as an add leaves it, with one file of the given content.
const addStoredVersion = async (params: {
  store: PackageStore;
  name: PackageName;
  version: Version;
  content: string;
}): Promise<string> =>
{
  const folderPath = params.store.getPackageFolderPath({
    name: params.name,
    version: params.version,
    integrity: storedIntegrity,
  });

  await mkdir(folderPath, { recursive: true });
  await writeFile(join(folderPath, 'lib.rt'), params.content);

  return folderPath;
};

const createLinkedProject = async (params: {
  store: PackageStore;
  folderName: string;
  targetFolderPaths: Record<PackageName, string>;
}): Promise<string> =>
{
  const projectFolderPath = join(testFolderPath, params.folderName);

  await mkdir(projectFolderPath);
  expect(await params.store.saveLinkedProject(projectFolderPath)).toEqual({ success: true, value: null });
  expect(await saveCrateLinks({ projectFolderPath: projectFolderPath, targetFolderPaths: params.targetFolderPaths }))
    .toMatchObject({ success: true });

  return projectFolderPath;
};

// Each entry below the folder with its kind, following no link.
const loadTreeEntries = async (folderPath: string, prefix = ''): Promise<string[]> =>
{
  const names = await readdir(join(folderPath, prefix));
  const entries: string[] = [];

  for (const name of names.toSorted())
  {
    const relativePath = prefix === '' ? name : `${prefix}/${name}`;
    const stats = await lstat(join(folderPath, relativePath));

    if (stats.isSymbolicLink())
    {
      entries.push(`${relativePath} link`);

      continue;
    }

    if (!stats.isDirectory())
    {
      entries.push(`${relativePath} file`);

      continue;
    }

    entries.push(`${relativePath} folder`, ...await loadTreeEntries(folderPath, relativePath));
  }

  return entries;
};

describe('planStorePrune', () =>
{
  const linkedVersion: StoredEntry = {
    kind: 'version',
    name: jsonName,
    version: firstVersion,
    integrity: storedIntegrity,
    realFolderPath: '/s/json/1',
  };
  const unlinkedVersion: StoredEntry = {
    kind: 'version',
    name: jsonName,
    version: secondVersion,
    integrity: storedIntegrity,
    realFolderPath: '/s/json/2',
  };
  const olderUnlinkedVersion: StoredEntry = {
    kind: 'version',
    name: jsonName,
    version: versionSchema.parse('1.10.0'),
    integrity: storedIntegrity,
    realFolderPath: '/s/json/1.10',
  };
  const remains: StoredEntry = { kind: 'remains', name: jsonName, folderName: remainsFolderName };
  const scopedVersion: StoredEntry = {
    kind: 'version',
    name: scopedName,
    version: firstVersion,
    integrity: storedIntegrity,
    realFolderPath: '/s/acme/1',
  };
  const presentProject: LinkedProject = {
    kind: 'present',
    recordName: toRecordName('a'.repeat(64)),
    projectFolderPath: '/p/app',
  };
  const goneProject: LinkedProject = {
    kind: 'gone',
    recordName: toRecordName('b'.repeat(64)),
    projectFolderPath: '/p/old',
  };

  it('removes the unlinked versions and all remains, ordered by name, then version, then remains', () =>
  {
    const plan = planStorePrune({
      storedEntries: [remains, unlinkedVersion, linkedVersion, olderUnlinkedVersion, scopedVersion],
      linkedProjects: [presentProject, goneProject],
      linkTargetPaths: ['/s/json/1', '/elsewhere/lib'],
    });

    expect(plan).toEqual({
      removals: [scopedVersion, olderUnlinkedVersion, unlinkedVersion, remains],
      keptVersionCount: 1,
      linkedProjectCount: 1,
      forgottenProjects: [goneProject],
    });
  });

  it('orders two archives of one version by their integrities, the folder without one first', () =>
  {
    const otherArchive: StoredEntry = {
      ...unlinkedVersion,
      integrity: otherIntegrity,
      realFolderPath: '/s/json/2-other',
    };
    const earlierLayout: StoredEntry = { ...unlinkedVersion, integrity: null, realFolderPath: '/s/json/2-earlier' };

    const plan = planStorePrune({
      storedEntries: [otherArchive, unlinkedVersion, earlierLayout],
      linkedProjects: [],
      linkTargetPaths: [],
    });

    expect(plan.removals).toEqual([earlierLayout, unlinkedVersion, otherArchive]);
  });

  it('keeps every linked version and removes nothing', () =>
  {
    const plan = planStorePrune({
      storedEntries: [linkedVersion],
      linkedProjects: [presentProject],
      linkTargetPaths: ['/s/json/1'],
    });

    expect(plan).toEqual({ removals: [], keptVersionCount: 1, linkedProjectCount: 1, forgottenProjects: [] });
  });
});

describe('the package store commands', () =>
{
  it('forgets a project whose parent folder has become a file and leaves the file alone', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const parent = join(testFolderPath, 'old');
    const project = join(parent, 'app');

    await mkdir(project, { recursive: true });
    const recorded = await realpath(project);
    getSpecValue(await store.saveLinkedProject(project));
    await rm(parent, { recursive: true });
    await writeFile(parent, 'replacement');

    for (const isDryRun of [true, false])
    {
      expect(await runStorePrune({ store: store, isDryRun: isDryRun })).toMatchObject({
        forgottenProjectFolderPaths: [recorded],
      });
    }

    expect(getSpecValue(await store.loadLinkedProjects())).toEqual([]);
    expect(await readFile(parent, 'utf8')).toBe('replacement');
  });

  it.each(['measure', 'delete'])('skips a version another prune removed just before the %s step', async (step) =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const { measureStoredEntry, deleteStoredEntry } = store;

    await addStoredVersion({ store: store, name: jsonName, version: firstVersion, content: 'first' });
    await addStoredVersion({ store: store, name: jsonName, version: secondVersion, content: 'second' });

    if (step === 'measure')
    {
      vi.spyOn(store, 'measureStoredEntry').mockImplementationOnce(async (entry) =>
      {
        getSpecValue(await deleteStoredEntry(entry));

        return measureStoredEntry(entry);
      });
    }
    else
    {
      vi.spyOn(store, 'deleteStoredEntry').mockImplementationOnce(async (entry) =>
      {
        getSpecValue(await deleteStoredEntry(entry));

        return deleteStoredEntry(entry);
      });
    }

    expect(await runStorePrune({ store: store, isDryRun: false })).toMatchObject({
      removals: [{ kind: 'version', name: jsonName, version: secondVersion, sizeBytes: 6 }],
      freedBytes: 6,
    });
    expect(getSpecValue(await store.loadStoredEntries())).toEqual([]);
    expect(reportedEvents.at(-1)).toMatchObject({ progress: { done: 2, total: 2 } });
  });

  const setUpTwoProjectsAndOneGone = async (): Promise<{
    store: PackageStore;
    goneProjectFolderPath: string;
  }> =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const linkedJson = await addStoredVersion({
      store: store,
      name: jsonName,
      version: firstVersion,
      content: 'json 1',
    });
    const linkedFilePath = await addStoredVersion({
      store: store,
      name: filePathName,
      version: firstVersion,
      content: 'file_path 1',
    });
    const scopedFolderPath = await addStoredVersion({
      store: store,
      name: scopedName,
      version: firstVersion,
      content: 'acme',
    });

    await addStoredVersion({ store: store, name: jsonName, version: secondVersion, content: 'json 2.0.0' });
    await createLinkedProject({ store: store, folderName: 'app', targetFolderPaths: { [jsonName]: linkedJson } });
    await createLinkedProject({
      store: store,
      folderName: 'tool',
      targetFolderPaths: { [jsonName]: linkedJson, [filePathName]: linkedFilePath },
    });

    const goneProjectFolderPath = await createLinkedProject({
      store: store,
      folderName: 'old',
      targetFolderPaths: { [scopedName]: scopedFolderPath },
    });
    const realGoneProjectFolderPath = await realpath(goneProjectFolderPath);

    await rm(goneProjectFolderPath, { recursive: true });

    return { store: store, goneProjectFolderPath: realGoneProjectFolderPath };
  };

  it('lists every stored copy with a count of present projects and leaves the store alone', async () =>
  {
    const { store } = await setUpTwoProjectsAndOneGone();
    const entriesBefore = await loadTreeEntries(store.rootFolderPath);
    const measure = vi.spyOn(store, 'measureStoredEntry');
    const listed = await listStore(store, '--json');
    const details = { integrity: storedIntegrity, sizeBytes: null, projectFolderPaths: null };

    expect(listed.exitStatus).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual({
      ok: true,
      result: {
        name: null,
        totalBytes: null,
        versions: [
          { ...details, name: scopedName, version: firstVersion, linkedProjectCount: 0 },
          { ...details, name: filePathName, version: firstVersion, linkedProjectCount: 1 },
          { ...details, name: jsonName, version: firstVersion, linkedProjectCount: 2 },
          { ...details, name: jsonName, version: secondVersion, linkedProjectCount: 0 },
        ],
      },
    });
    expect(measure).not.toHaveBeenCalled();
    const plain = await listStore(store, '--plain');

    expect(plain.stdout).toContain('@acme/file_path');
    expect(plain.stdout).toMatch(/json +1\.0\.0 +2/u);
    expect(plain.stdout).not.toContain(testFolderPath);
    expect(await loadTreeEntries(store.rootFolderPath)).toEqual(entriesBefore);
    expect(getSpecValue(await store.loadLinkedProjects())).toHaveLength(3);
  });

  it('measures only the copies asked for and names each project once on request', async () =>
  {
    const { store } = await setUpTwoProjectsAndOneGone();
    const app = await realpath(join(testFolderPath, 'app'));
    const tool = await realpath(join(testFolderPath, 'tool'));
    const linked = store.getPackageFolderPath({ name: jsonName, version: firstVersion, integrity: storedIntegrity });
    getSpecValue(
      await saveCrateLinks({
        projectFolderPath: app,
        targetFolderPaths: { [jsonName]: linked, [filePathName]: linked },
      }),
    );
    const measure = vi.spyOn(store, 'measureStoredEntry');
    const listed = await listStore(store, 'json', '--projects', '--size', '--json');

    expect(listed.exitStatus).toBe(0);
    expect(JSON.parse(listed.stdout)).toMatchObject({
      result: {
        name: jsonName,
        totalBytes: 16,
        versions: [
          { version: firstVersion, sizeBytes: 6, linkedProjectCount: 2, projectFolderPaths: [app, tool] },
          { version: secondVersion, sizeBytes: 10, linkedProjectCount: 0, projectFolderPaths: [] },
        ],
      },
    });
    expect(measure).toHaveBeenCalledTimes(2);
    const plain = await listStore(store, 'json', '--size', '--projects', '--plain');

    expect(plain.stdout).toContain(app);
    expect(plain.stdout).toContain(tool);
    expect(plain.stdout).toContain('16 bytes');
    expect(plain.stdout).not.toContain('@acme/file_path');
    expect(JSON.parse((await listStore(store, '@acme/file_path', '--size', '--json')).stdout)).toMatchObject({
      result: { name: scopedName, totalBytes: 4, versions: [{ name: scopedName }] },
    });
  });

  it('lists an empty store without creating it and refuses invalid names before reading it', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const load = vi.spyOn(store, 'loadStoredEntries');

    const extra = await listStore(store, 'json', 'text', '--json');
    const invalid = await listStore(store, 'json@1.0.0', '--json');

    expect(extra.exitStatus).toBe(1);
    expect(JSON.parse(extra.stdout)).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
    expect(invalid.exitStatus).toBe(1);
    expect(JSON.parse(invalid.stdout)).toMatchObject({ ok: false, error: { code: 'invalid-package-name' } });
    expect(load).not.toHaveBeenCalled();
    expect((await listStore(store, '--plain')).stdout).toBe('No stored packages\n');
    expect(JSON.parse((await listStore(store, 'json', '--size', '--json')).stdout)).toEqual({
      ok: true,
      result: { name: jsonName, totalBytes: 0, versions: [] },
    });
    expect(await isPathPresent(store.rootFolderPath)).toBe(false);
  });

  it('ends a listing on a failed measurement without reporting a partial total', async () =>
  {
    const { store } = await setUpTwoProjectsAndOneGone();
    const error = { code: 'file-system-failed', message: 'The folder is busy.', fix: 'Close what holds it.' } as const;
    vi.spyOn(store, 'measureStoredEntry')
      .mockResolvedValueOnce({ success: true, value: 4 })
      .mockResolvedValueOnce({ success: false, error: error });
    const listed = await listStore(store, '--size', '--json');

    expect(listed.exitStatus).toBe(1);
    expect(JSON.parse(listed.stdout)).toEqual({ ok: false, error: error });
    expect(getSpecValue(await store.loadStoredEntries())).toHaveLength(4);
  });

  it('keeps archives of the same version distinct, excluding interrupted removals and copies gone during measurement', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'store'));
    const entry = { kind: 'version', name: jsonName, version: firstVersion } as const;
    vi.spyOn(store, 'loadStoredEntries').mockResolvedValue({
      success: true,
      value: [
        { ...entry, realFolderPath: '/b', integrity: otherIntegrity },
        { kind: 'remains', name: jsonName, folderName: remainsFolderName },
        { ...entry, realFolderPath: '/a', integrity: storedIntegrity },
        { ...entry, realFolderPath: '/old', integrity: null },
      ],
    });
    vi.spyOn(store, 'measureStoredEntry').mockImplementation((copy) =>
    {
      return Promise.resolve({ success: true, value: copy.kind === 'version' && copy.integrity === null ? null : 8 });
    });
    const plain = await listStore(store, '--plain');

    expect(plain.stdout).toContain(storedIntegrity);
    expect(plain.stdout).toContain(otherIntegrity);
    expect(plain.stdout).not.toContain(remainsFolderName);
    expect(JSON.parse((await listStore(store, '--size', '--json')).stdout)).toMatchObject({
      result: { totalBytes: 16, versions: [{ integrity: storedIntegrity }, { integrity: otherIntegrity }] },
    });
  });

  it('removes the versions no link reaches, keeps the linked ones, and forgets the gone project', async () =>
  {
    const world = await setUpTwoProjectsAndOneGone();

    const result = await runStorePrune({ store: world.store, isDryRun: false });

    expect(result).toEqual({
      isDryRun: false,
      removals: [
        { kind: 'version', name: scopedName, version: firstVersion, sizeBytes: 4 },
        { kind: 'version', name: jsonName, version: secondVersion, sizeBytes: 10 },
      ],
      freedBytes: 14,
      keptVersionCount: 2,
      linkedProjectCount: 2,
      forgottenProjectFolderPaths: [world.goneProjectFolderPath],
    });
    expect(drawSpecResult(storePruneCommand, result)).toEqual({
      person: `
  ✓ Removed 2 packages, freed 14 bytes
    Kept 2 versions that 2 projects link to

  ✓ Forgot 1 project whose folder is gone
    ${world.goneProjectFolderPath}
`,
      plain: `Removed 2 packages, freed 14 bytes
  Kept 2 versions that 2 projects link to
@acme/file_path 1.0.0  4 bytes
json 2.0.0             10 bytes
Forgot 1 project whose folder is gone
  ${world.goneProjectFolderPath}
`,
    });
    expect(drawSpecResult(storePruneCommand, result, { isVerbose: true }).person).toContain('json 2.0.0');
    expect(await loadTreeEntries(world.store.rootFolderPath)).toEqual([
      '.projects folder',
      expect.stringMatching(/^\.projects\/[0-9a-f]{64} link$/u),
      expect.stringMatching(/^\.projects\/[0-9a-f]{64} link$/u),
      'file_path folder',
      `file_path/1.0.0${storedFolderSuffix} folder`,
      `file_path/1.0.0${storedFolderSuffix}/lib.rt file`,
      'json folder',
      `json/1.0.0${storedFolderSuffix} folder`,
      `json/1.0.0${storedFolderSuffix}/lib.rt file`,
    ]);

    const projects = await world.store.loadLinkedProjects();

    expect(projects.success ? projects.value.map((project) => project.kind) : projects).toEqual(['present', 'present']);
  });

  it('writes nothing with --dry-run and answers what it would remove and forget', async () =>
  {
    const world = await setUpTwoProjectsAndOneGone();
    const entriesBefore = await loadTreeEntries(world.store.rootFolderPath);

    const result = await runStorePrune({ store: world.store, isDryRun: true });

    expect(result).toMatchObject({
      isDryRun: true,
      removals: [{ name: scopedName }, { name: jsonName, version: secondVersion }],
      freedBytes: 14,
      forgottenProjectFolderPaths: [world.goneProjectFolderPath],
    });
    expect(drawSpecResult(storePruneCommand, result).person).toBe(`
  ✓ A prune would remove 2 packages and free 14 bytes
    Kept 2 versions that 2 projects link to

  @acme/file_path 1.0.0   4 bytes
  json 2.0.0              10 bytes

  ✓ It would forget 1 project whose folder is gone
    ${world.goneProjectFolderPath}

  Next   b store prune
`);
    expect(await loadTreeEntries(world.store.rootFolderPath)).toEqual(entriesBefore);
  });

  it.each([
    { isDryRun: false, label: 'Removing packages' },
    { isDryRun: true, label: 'Measuring packages' },
  ])('reports the read of the store and each package as an activity, with dry run $isDryRun', async (example) =>
  {
    const world = await setUpTwoProjectsAndOneGone();

    await runStorePrune({ store: world.store, isDryRun: example.isDryRun });

    expect(reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading the store', progress: null },
      { kind: 'activity', label: example.label, progress: { done: 0, total: 2 } },
      { kind: 'activity', label: example.label, progress: { done: 1, total: 2 } },
      { kind: 'activity', label: example.label, progress: { done: 2, total: 2 } },
    ]);
  });

  it('keeps every file outside the store that a link in it reaches, and counts none of them', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const outsideFolderPath = join(testFolderPath, 'outside');
    const outsideFilePath = join(outsideFolderPath, 'precious.txt');
    const versionFolderPath = await addStoredVersion({
      store: store,
      name: jsonName,
      version: firstVersion,
      content: 'json',
    });
    const innerLinkPath = join(versionFolderPath, 'escape');
    const nameFolderLinkPath = join(store.rootFolderPath, 'yaml');
    const versionFolderLinkPath = store.getPackageFolderPath({
      name: filePathName,
      version: firstVersion,
      integrity: storedIntegrity,
    });

    await mkdir(outsideFolderPath);
    await writeFile(outsideFilePath, 'a'.repeat(1000));
    await symlink(outsideFolderPath, innerLinkPath);
    await symlink(outsideFolderPath, nameFolderLinkPath);
    await mkdir(dirname(versionFolderLinkPath));
    await symlink(outsideFolderPath, versionFolderLinkPath);

    const innerLinkBytes = (await lstat(innerLinkPath)).size;
    const result = await runStorePrune({ store: store, isDryRun: false });

    expect(result.removals).toEqual([
      { kind: 'version', name: jsonName, version: firstVersion, sizeBytes: 4 + innerLinkBytes },
    ]);
    expect(result.freedBytes).toBe(4 + innerLinkBytes);
    expect(await readFile(outsideFilePath, 'utf8')).toBe('a'.repeat(1000));
    expect(await readlink(nameFolderLinkPath)).toBe(outsideFolderPath);
    expect(await readlink(versionFolderLinkPath)).toBe(outsideFolderPath);
    expect(await isPathPresent(versionFolderPath)).toBe(false);
  });

  it('keeps a version a project linked under the other spelling of a symlinked RATTLEBELL_HOME', async () =>
  {
    const realHomeFolderPath = join(testFolderPath, 'real-home');
    const linkedHomeFolderPath = join(testFolderPath, 'linked-home');

    await mkdir(realHomeFolderPath);
    await symlink(realHomeFolderPath, linkedHomeFolderPath);

    const realSpellingStore = createPackageStore(join(realHomeFolderPath, 'store'));
    const linkedSpellingStore = createPackageStore(join(linkedHomeFolderPath, 'store'));
    const versionFolderPath = await addStoredVersion({
      store: realSpellingStore,
      name: jsonName,
      version: firstVersion,
      content: 'json',
    });

    await createLinkedProject({
      store: realSpellingStore,
      folderName: 'app',
      targetFolderPaths: { [jsonName]: versionFolderPath },
    });

    const result = await runStorePrune({ store: linkedSpellingStore, isDryRun: false });

    expect(result).toMatchObject({ removals: [], keptVersionCount: 1, linkedProjectCount: 1 });
    expect(await isPathPresent(versionFolderPath)).toBe(true);
  });

  it('removes a folder of the layout without an integrity once no link reaches it, and keeps a linked one', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const linkedFolderPath = join(store.rootFolderPath, 'json', '1.0.0');
    const unlinkedFolderPath = join(store.rootFolderPath, 'json', '2.0.0');

    await mkdir(linkedFolderPath, { recursive: true });
    await writeFile(join(linkedFolderPath, 'lib.rt'), 'json 1');
    await mkdir(unlinkedFolderPath);
    await writeFile(join(unlinkedFolderPath, 'lib.rt'), 'json 2.0.0');
    await createLinkedProject({ store: store, folderName: 'app', targetFolderPaths: { [jsonName]: linkedFolderPath } });

    const result = await runStorePrune({ store: store, isDryRun: false });

    expect(result).toMatchObject({
      removals: [{ kind: 'version', name: jsonName, version: secondVersion, sizeBytes: 10 }],
      keptVersionCount: 1,
    });
    expect(await isPathPresent(linkedFolderPath)).toBe(true);
    expect(await isPathPresent(unlinkedFolderPath)).toBe(false);
  });

  it('removes and reports the remains of an interrupted prune', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const remainsFolderPath = join(store.rootFolderPath, 'json', remainsFolderName);

    await mkdir(remainsFolderPath, { recursive: true });
    await writeFile(join(remainsFolderPath, 'lib.rt'), 'half');

    const result = await runStorePrune({ store: store, isDryRun: false });

    expect(result.removals).toEqual([{ kind: 'remains', name: jsonName, sizeBytes: 4 }]);
    expect(drawSpecResult(storePruneCommand, result).plain).toBe(`Removed 1 package, freed 4 bytes
  Kept 0 versions that 0 projects link to
the remains of an interrupted prune in json  4 bytes
`);
    expect(await readdir(store.rootFolderPath)).toEqual([]);
  });

  it('answers a failed deletion with what it removed before it, and keeps what came after', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const deleteStoredEntry = store.deleteStoredEntry;

    await addStoredVersion({ store: store, name: scopedName, version: firstVersion, content: 'acme' });

    const failingFolderPath = await addStoredVersion({
      store: store,
      name: jsonName,
      version: secondVersion,
      content: 'json 2.0.0',
    });

    vi.spyOn(store, 'deleteStoredEntry').mockImplementation(async (entry) =>
    {
      if (entry.name !== jsonName)
      {
        return deleteStoredEntry(entry);
      }

      return {
        success: false,
        error: { code: 'file-system-failed', message: 'The folder is busy.', fix: 'Close what holds it.' },
      };
    });

    const outcome = await runStorePruneOutcome({ store: store, isDryRun: false });

    expect(outcome).toEqual({
      success: false,
      error: {
        code: 'file-system-failed',
        message: `The folder is busy.
Removed @acme/file_path 1.0.0, 4 bytes.
Freed 4 bytes before the failure.`,
        fix: 'Close what holds it.',
      },
    });
    expect(await isPathPresent(failingFolderPath)).toBe(true);
  });

  it('says so when nothing is to remove', async () =>
  {
    const store = createPackageStore(join(testFolderPath, 'home', 'store'));
    const versionFolderPath = await addStoredVersion({
      store: store,
      name: jsonName,
      version: firstVersion,
      content: 'json',
    });

    await createLinkedProject({
      store: store,
      folderName: 'app',
      targetFolderPaths: { [jsonName]: versionFolderPath },
    });

    const result = await runStorePrune({ store: store, isDryRun: false });

    expect(drawSpecResult(storePruneCommand, result).plain).toBe(`The store holds nothing to remove
  Kept 1 version that 1 project links to
`);
  });
});
