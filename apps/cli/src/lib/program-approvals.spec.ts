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
  it.each(['native', 'container'] as const)(
    'holds a saved approval of a $0 run for a later bell, and for its registry, name, and version alone',
    async (routeKind) =>
    {
      const { approvals, filePath } = await createApprovalsFixture();

      expect(await approvals.hasApproval(APPROVED_VERSION, routeKind)).toBe(false);
      getSpecValue(await approvals.saveApproval(APPROVED_VERSION, routeKind));

      const laterApprovals = createProgramApprovals(filePath);
      const otherVersions = [
        { ...APPROVED_VERSION, registryUrl: 'https://r.test' },
        { ...APPROVED_VERSION, name: packageNameSchema.parse('acme__json') },
        { ...APPROVED_VERSION, version: versionSchema.parse('1.2.1') },
      ];

      expect(await laterApprovals.hasApproval(APPROVED_VERSION, routeKind)).toBe(true);
      expect(await Promise.all(otherVersions.map((version) => laterApprovals.hasApproval(version, routeKind))))
        .toEqual([false, false, false]);
    },
  );

  it('lets an approval with the rights of the user cover a container, and not the other way round', async () =>
  {
    const { approvals: nativeApprovals } = await createApprovalsFixture();
    const { approvals: containerApprovals } = await createApprovalsFixture();

    getSpecValue(await nativeApprovals.saveApproval(APPROVED_VERSION, 'native'));
    getSpecValue(await containerApprovals.saveApproval(APPROVED_VERSION, 'container'));

    expect(await nativeApprovals.hasApproval(APPROVED_VERSION, 'container')).toBe(true);
    expect(await containerApprovals.hasApproval(APPROVED_VERSION, 'native')).toBe(false);
  });

  it('keeps the approvals before the one it saves', async () =>
  {
    const { approvals } = await createApprovalsFixture();
    const laterVersion = { ...APPROVED_VERSION, version: versionSchema.parse('1.3.0') };

    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, 'native'));
    getSpecValue(await approvals.saveApproval(laterVersion, 'container'));

    expect(await approvals.hasApproval(APPROVED_VERSION, 'native')).toBe(true);
    expect(await approvals.hasApproval(laterVersion, 'container')).toBe(true);
  });

  it('reads the file of an older bell, which knew no container', async () =>
  {
    const { approvals, filePath } = await createApprovalsFixture();
    await mkdir(dirname(filePath));
    await writeFile(filePath, JSON.stringify({ approvals: [APPROVED_VERSION] }));

    expect(await approvals.hasApproval(APPROVED_VERSION, 'native')).toBe(true);
  });

  it.each([
    { case: 'no JSON', text: '{"approvals": [' },
    { case: 'JSON of another form', text: '{"approvals": {"acme__http": true}}' },
  ])('reads a file of $case as no approval, and a save writes a whole new one', async (testCase) =>
  {
    const { approvals, filePath } = await createApprovalsFixture();
    await mkdir(dirname(filePath));
    await writeFile(filePath, testCase.text);

    expect(await approvals.hasApproval(APPROVED_VERSION, 'native')).toBe(false);
    getSpecValue(await approvals.saveApproval(APPROVED_VERSION, 'native'));
    expect(await approvals.hasApproval(APPROVED_VERSION, 'native')).toBe(true);
  });
});
