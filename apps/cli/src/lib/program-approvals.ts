import { z } from 'zod';

import type { BellResult } from '@rattlebell/contract/errors';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { ProgramRoute } from '../toolchain/host.ts';

import { loadJsonFile, saveJsonFileInPrivateFolder } from './json-file.ts';

const approvedVersionSchema = z.object({
  registryUrl: z.string(),
  name: packageNameSchema,
  version: versionSchema,
});

const approvalsFileSchema = z.object({
  // To run with the rights of the user, which covers a run in a container too.
  approvals: z.array(approvedVersionSchema),
  // To run in a container alone; a file of an older bell lacks them.
  containerApprovals: z.array(approvedVersionSchema).default([]),
});

type ApprovedVersion = z.infer<typeof approvedVersionSchema>;

type ApprovalsFile = z.infer<typeof approvalsFileSchema>;

// The versions whose programs a person on this machine agreed to run, by how the machine runs them.
export type ProgramApprovals = {
  // A file that is missing, unreadable, or broken holds no approval, so the person is asked again.
  hasApproval: (version: ApprovedVersion, routeKind: ProgramRoute['kind']) => Promise<boolean>;
  // Replaces a broken file with a whole new one.
  saveApproval: (version: ApprovedVersion, routeKind: ProgramRoute['kind']) => Promise<BellResult<null>>;
};

export const PROGRAM_APPROVALS_FILE_NAME = 'program-approvals.json';

const loadApprovalsFile = async (filePath: string): Promise<ApprovalsFile> =>
{
  const outcome = await loadJsonFile({ filePath: filePath, schema: approvalsFileSchema });

  return outcome.kind === 'parsed' ? outcome.value : { approvals: [], containerApprovals: [] };
};

const includesVersion = (approvals: ApprovedVersion[], version: ApprovedVersion): boolean =>
{
  return approvals.some((approval) =>
  {
    return approval.registryUrl === version.registryUrl
      && approval.name === version.name
      && approval.version === version.version;
  });
};

const isApproved = (file: ApprovalsFile, version: ApprovedVersion, routeKind: ProgramRoute['kind']): boolean =>
{
  switch (routeKind)
  {
    case 'native':
      return includesVersion(file.approvals, version);
    case 'container':
      return includesVersion([...file.approvals, ...file.containerApprovals], version);
  }
};

const addApproval = (file: ApprovalsFile, version: ApprovedVersion, routeKind: ProgramRoute['kind']): ApprovalsFile =>
{
  const approval: ApprovedVersion = {
    registryUrl: version.registryUrl,
    name: version.name,
    version: version.version,
  };

  switch (routeKind)
  {
    case 'native':
      return { ...file, approvals: [...file.approvals, approval] };
    case 'container':
      return { ...file, containerApprovals: [...file.containerApprovals, approval] };
  }
};

export const createProgramApprovals = (filePath: string): ProgramApprovals =>
{
  return {
    hasApproval: async (version, routeKind) => isApproved(await loadApprovalsFile(filePath), version, routeKind),
    saveApproval: async (version, routeKind) =>
    {
      const file = await loadApprovalsFile(filePath);

      if (isApproved(file, version, routeKind))
      {
        return { success: true, value: null };
      }

      return saveJsonFileInPrivateFolder({
        filePath: filePath,
        value: addApproval(file, version, routeKind),
        fileMode: 0o600,
      });
    },
  };
};
