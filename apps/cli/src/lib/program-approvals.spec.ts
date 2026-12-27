import type { ProgramApprovals } from './program-approvals.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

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

// The file sits in a folder that does not exist yet, so a save has to create it.
const createApprovalsFixture = async (): Promise<{ approvals: ProgramApprovals; filePath: string; }> =>
{
  const filePath = join(await createTemporaryFolder(), 'home', PROGRAM_APPROVALS_FILE_NAME);

  return { approvals: createProgramApprovals(filePath), filePath: filePath };
};

describe('createProgramApprovals', () =>
{
  it('holds a saved approval for a later bell, and for its registry, name, and version alone', async () =>
  {
    const { approvals, filePath } = await createApprovalsFixture();

    expect(await approvals.hasApproval(APPROVED_VERSION)).toBe(false);
    getSpecValue(await approvals.saveApproval(APPROVED_VERSION));

    const laterApprovals = createProgramApprovals(filePath);

    expect(await laterApprovals.hasApproval(APPROVED_VERSION)).toBe(true);
    expect(await laterApprovals.hasApproval({ ...APPROVED_VERSION, registryUrl: 'https://r.test' })).toBe(false);
    expect(await laterApprovals.hasApproval({ ...APPROVED_VERSION, name: packageNameSchema.parse('acme__json') }))
      .toBe(false);
    expect(await laterApprovals.hasApproval({ ...APPROVED_VERSION, version: versionSchema.parse('1.2.1') }))
      .toBe(false);
  });

  it('keeps the approvals before the one it saves', async () =>
  {
    const { approvals } = await createApprovalsFixture();
    const laterVersion = { ...APPROVED_VERSION, version: versionSchema.parse('1.3.0') };

    getSpecValue(await approvals.saveApproval(APPROVED_VERSION));
    getSpecValue(await approvals.saveApproval(laterVersion));

    expect(await approvals.hasApproval(APPROVED_VERSION)).toBe(true);
    expect(await approvals.hasApproval(laterVersion)).toBe(true);
  });

  it.each([
    { case: 'no JSON', text: '{"approvals": [' },
    { case: 'JSON of another form', text: '{"approvals": {"acme__http": true}}' },
  ])('reads a file of $case as no approval, and a save writes a whole new one', async (testCase) =>
  {
    const { approvals, filePath } = await createApprovalsFixture();
    await mkdir(dirname(filePath));
    await writeFile(filePath, testCase.text);

    expect(await approvals.hasApproval(APPROVED_VERSION)).toBe(false);
    getSpecValue(await approvals.saveApproval(APPROVED_VERSION));
    expect(await approvals.hasApproval(APPROVED_VERSION)).toBe(true);
  });
});
