import { z } from 'zod';

import type { BellResult } from '@rattlebell/contract/errors';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { loadJsonFile, saveJsonFileInPrivateFolder } from './json-file.ts';

const approvedVersionSchema = z.object({
  registryUrl: z.string(),
  name: packageNameSchema,
  version: versionSchema,
});

const approvalsFileSchema = z.object({ approvals: z.array(approvedVersionSchema) });

type ApprovedVersion = z.infer<typeof approvedVersionSchema>;

// The versions whose programs a person on this machine agreed to run.
export type ProgramApprovals = {
  // A file that is missing, unreadable, or broken holds no approval, so the person is asked again.
  hasApproval: (version: ApprovedVersion) => Promise<boolean>;
  // Replaces a broken file with a whole new one.
  saveApproval: (version: ApprovedVersion) => Promise<BellResult<null>>;
};

export const PROGRAM_APPROVALS_FILE_NAME = 'program-approvals.json';

const loadApprovedVersions = async (filePath: string): Promise<ApprovedVersion[]> =>
{
  const outcome = await loadJsonFile({ filePath: filePath, schema: approvalsFileSchema });

  return outcome.kind === 'parsed' ? outcome.value.approvals : [];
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

export const createProgramApprovals = (filePath: string): ProgramApprovals =>
{
  return {
    hasApproval: async (version) => includesVersion(await loadApprovedVersions(filePath), version),
    saveApproval: async (version) =>
    {
      const approvals = await loadApprovedVersions(filePath);

      if (includesVersion(approvals, version))
      {
        return { success: true, value: null };
      }

      return saveJsonFileInPrivateFolder({
        filePath: filePath,
        value: {
          approvals: [
            ...approvals,
            { registryUrl: version.registryUrl, name: version.name, version: version.version },
          ],
        },
        fileMode: 0o600,
      });
    },
  };
};
