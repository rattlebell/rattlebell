import type { ApprovedFiles, NeededFiles, ProgramApprovals } from './program-approvals.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createProgramApprovals, PROGRAM_APPROVALS_FILE_NAME } from './program-approvals.ts';

const APPROVED_VERSION = {
  registryUrl: 'https://rattlebell.com',
  name: packageNameSchema.parse('acme__http'),
  version: versionSchema.parse('1.2.0'),
};

const HTTP = computeIntegrity(Buffer.from('http'));
const MIGRATE = computeIntegrity(Buffer.from('migrate'));
const OTHER_HTTP = computeIntegrity(Buffer.from('http of another combination'));
const SOURCE = computeIntegrity(Buffer.from('source'));
const OTHER_SOURCE = computeIntegrity(Buffer.from('source of another version below'));

const APPROVED_FILES: ApprovedFiles = { programs: [HTTP, MIGRATE], sources: [SOURCE] };
const NEEDED_HTTP: NeededFiles = { programs: [HTTP], sources: null };

// The file sits in a folder that does not exist yet, so a save has to create it.
const createApprovalsFixture = async (): Promise<{ approvals: ProgramApprovals; filePath: string; }> =>
{
  const filePath = join(await createTemporaryFolder(), 'home', PROGRAM_APPROVALS_FILE_NAME);

  return { approvals: createProgramApprovals(filePath), filePath: filePath };
};

describe('createProgramApprovals', () =>
{
  it.each(['native', 'container'] as const)(
    'holds a saved approval of a $0 run for a later bell, and for its registry, name, and version alone',
    async (routeKind) =>
    {
      const { approvals, filePath } = await createApprovalsFixture();

      expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, routeKind)).toBe('none');
      getSpecValue(await approvals.saveApproval(APPROVED_VERSION, APPROVED_FILES, routeKind));

      const laterApprovals = createProgramApprovals(filePath);
      const otherVersions = [
        { ...APPROVED_VERSION, registryUrl: 'https://r.test' },
        { ...APPROVED_VERSION, name: packageNameSchema.parse('acme__json') },
        { ...APPROVED_VERSION, version: versionSchema.parse('1.2.1') },
      ];

      expect(await laterApprovals.findApproval(APPROVED_VERSION, NEEDED_HTTP, routeKind)).toBe('approved');
      expect(
        await Promise.all(otherVersions.map((version) => laterApprovals.findApproval(version, NEEDED_HTTP, routeKind))),
      ).toEqual(['none', 'none', 'none']);
    },
  );

  it.each<{ title: string; needed: NeededFiles; state: string; }>([
    { title: 'every listed file', needed: { programs: [MIGRATE, HTTP], sources: null }, state: 'approved' },
    { title: 'a build from the same sources', needed: { programs: [], sources: [SOURCE] }, state: 'approved' },
    { title: 'no other file of the version', needed: { programs: [OTHER_HTTP], sources: null }, state: 'changed' },
    {
      title: 'no file beside an approved one',
      needed: { programs: [HTTP, OTHER_HTTP], sources: null },
      state: 'changed',
    },
    { title: 'no build from other sources', needed: { programs: [], sources: [OTHER_SOURCE] }, state: 'changed' },
    {
      title: 'no build from more sources',
      needed: { programs: [], sources: [OTHER_SOURCE, SOURCE] },
      state: 'changed',
    },
  ])('lets a yes cover $title', async (testCase) =>
  {
    const { approvals } = await createApprovalsFixture();

    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'native'));

    expect(await approvals.findApproval(APPROVED_VERSION, testCase.needed, 'native')).toBe(testCase.state);
  });

  it('keeps the files of an earlier yes beside those of a later one, in one entry per version', async () =>
  {
    const { approvals, filePath } = await createApprovalsFixture();
    const laterFiles: ApprovedFiles = { programs: [OTHER_HTTP], sources: [OTHER_SOURCE] };

    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'native'));
    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, laterFiles, 'native'));
    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, laterFiles, 'native'));

    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('approved');
    expect(
      await approvals.findApproval(APPROVED_VERSION, { programs: [OTHER_HTTP], sources: [OTHER_SOURCE] }, 'native'),
    )
      .toBe('approved');
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
      approvals: [{ ...APPROVED_VERSION, files: [APPROVED_FILES, laterFiles] }],
      containerApprovals: [],
    });
  });

  it('lets an approval with the rights of the user cover a container, and not the other way round', async () =>
  {
    const { approvals: nativeApprovals } = await createApprovalsFixture();
    const { approvals: containerApprovals } = await createApprovalsFixture();

    getSpecValue(await nativeApprovals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'native'));
    getSpecValue(await containerApprovals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'container'));

    expect(await nativeApprovals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'container')).toBe('approved');
    expect(await containerApprovals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('none');
  });

  it('keeps the approvals before the one it saves', async () =>
  {
    const { approvals } = await createApprovalsFixture();
    const laterVersion = { ...APPROVED_VERSION, version: versionSchema.parse('1.3.0') };

    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'native'));
    getSpecValue(await approvals.saveApproval(laterVersion, APPROVED_FILES, 'container'));

    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('approved');
    expect(await approvals.findApproval(laterVersion, NEEDED_HTTP, 'container')).toBe('approved');
  });

  it('reads the entry of an older bell, which kept no files, as a yes to no file, and replaces it', async () =>
  {
    const { approvals, filePath } = await createApprovalsFixture();
    const otherVersion = { ...APPROVED_VERSION, version: versionSchema.parse('1.1.0') };
    await mkdir(dirname(filePath));
    // Also without the approvals of a container, which a still older bell did not know.
    await writeFile(filePath, JSON.stringify({ approvals: [APPROVED_VERSION, otherVersion] }));

    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('unrecorded');
    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'container')).toBe('unrecorded');

    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'native'));

    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('approved');
    expect(await approvals.findApproval(otherVersion, NEEDED_HTTP, 'native')).toBe('unrecorded');
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
      approvals: [{ ...otherVersion, files: [] }, { ...APPROVED_VERSION, files: [APPROVED_FILES] }],
      containerApprovals: [],
    });
  });

  it.each([
    { case: 'no JSON', text: '{"approvals": [' },
    { case: 'JSON of another form', text: '{"approvals": {"acme__http": true}}' },
  ])('reads a file of $case as no approval, and a save writes a whole new one', async (testCase) =>
  {
    const { approvals, filePath } = await createApprovalsFixture();
    await mkdir(dirname(filePath));
    await writeFile(filePath, testCase.text);

    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('none');
    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, APPROVED_FILES, 'native'));
    expect(await approvals.findApproval(APPROVED_VERSION, NEEDED_HTTP, 'native')).toBe('approved');
  });
});
