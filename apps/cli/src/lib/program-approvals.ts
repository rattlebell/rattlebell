import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import { packageNameSchema } from '@rattlebell/contract/names';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import type { ProgramRouteKind } from '../toolchain/host.ts';

import { loadJsonFile, saveJsonFileInPrivateFolder } from './json-file.ts';

// What one yes covers: the programs of a version as the registry listed them at that moment.
const approvedFilesSchema = z.object({
  // The SHA-256 of each program file the registry served for the version, in code unit order.
  programs: z.array(integritySchema),
  // The SHA-256 of the source of the version and of each version below it, in code unit order, which is what a build
  // on this machine takes.
  sources: z.array(integritySchema),
});

export type ApprovedFiles = z.infer<typeof approvedFilesSchema>;

const approvedVersionSchema = z.object({
  registryUrl: z.string(),
  name: packageNameSchema,
  version: versionSchema,
  // One entry per yes to other files. An entry of an older bell lacks them and so covers no file.
  files: z.array(approvedFilesSchema).default([]),
});

const approvalsFileSchema = z.object({
  // To run with the rights of the user, which covers a run in a container too.
  approvals: z.array(approvedVersionSchema),
  // To run in a container alone; a file of an older bell lacks them.
  containerApprovals: z.array(approvedVersionSchema).default([]),
});

type ApprovedVersion = z.infer<typeof approvedVersionSchema>;

type ApprovalsFile = z.infer<typeof approvalsFileSchema>;

export type VersionToApprove = Pick<ApprovedVersion, 'registryUrl' | 'name' | 'version'>;

// The files a call is about to run.
export type NeededFiles = {
  // Of each file it takes from the registry.
  programs: Integrity[];
  // Of the sources it builds from, as ApprovedFiles lists them; null where it builds nothing.
  sources: Integrity[] | null;
};

// approved: a person agreed to each of the needed files. changed: they agreed to the version, with other files.
// unrecorded: they agreed to the version with an older bell, which kept no files. none: nobody agreed to the version.
export type ApprovalState = 'approved' | 'changed' | 'unrecorded' | 'none';

// The versions whose programs a person on this machine agreed to run, by how the machine runs them and with the files
// they agreed to.
export type ProgramApprovals = {
  // A file that is missing, unreadable, or broken holds no approval, so the person is asked again.
  findApproval: (version: VersionToApprove, needed: NeededFiles, routeKind: ProgramRouteKind) => Promise<ApprovalState>;
  // Adds the files to those of the version, and replaces a broken file with a whole new one.
  saveApproval: (
    version: VersionToApprove,
    files: ApprovedFiles,
    routeKind: ProgramRouteKind,
  ) => Promise<BellResult<null>>;
};

export const PROGRAM_APPROVALS_FILE_NAME = 'program-approvals.json';

const loadApprovalsFile = async (filePath: string): Promise<ApprovalsFile> =>
{
  const outcome = await loadJsonFile({ filePath: filePath, schema: approvalsFileSchema });

  return outcome.kind === 'parsed' ? outcome.value : { approvals: [], containerApprovals: [] };
};

const isSameVersion = (approval: ApprovedVersion, version: VersionToApprove): boolean =>
{
  return approval.registryUrl === version.registryUrl
    && approval.name === version.name
    && approval.version === version.version;
};

const listRouteApprovals = (file: ApprovalsFile, routeKind: ProgramRouteKind): ApprovedVersion[] =>
{
  switch (routeKind)
  {
    case 'native':
      return file.approvals;
    case 'container':
      return [...file.approvals, ...file.containerApprovals];
  }
};

const findState = (
  file: ApprovalsFile,
  version: VersionToApprove,
  needed: NeededFiles,
  routeKind: ProgramRouteKind,
): ApprovalState =>
{
  const approvals = listRouteApprovals(file, routeKind).filter((approval) => isSameVersion(approval, version));
  const files = approvals.flatMap((approval) => approval.files);

  if (approvals.length === 0)
  {
    return 'none';
  }

  if (files.length === 0)
  {
    return 'unrecorded';
  }

  const isEveryProgramApproved = needed.programs.every((integrity) =>
  {
    return files.some((approved) => approved.programs.includes(integrity));
  });
  const isBuildApproved = needed.sources === null
    || files.some((approved) => isDeepStrictEqual(approved.sources, needed.sources));

  return isEveryProgramApproved && isBuildApproved ? 'approved' : 'changed';
};

const addFiles = (
  approvals: ApprovedVersion[],
  version: VersionToApprove,
  files: ApprovedFiles,
): ApprovedVersion[] =>
{
  const filesBefore = approvals
    .filter((approval) => isSameVersion(approval, version))
    .flatMap((approval) => approval.files)
    .filter((approved) => !isDeepStrictEqual(approved, files));

  return [
    ...approvals.filter((approval) => !isSameVersion(approval, version)),
    {
      registryUrl: version.registryUrl,
      name: version.name,
      version: version.version,
      files: [...filesBefore, files],
    },
  ];
};

const addApproval = (
  file: ApprovalsFile,
  version: VersionToApprove,
  files: ApprovedFiles,
  routeKind: ProgramRouteKind,
): ApprovalsFile =>
{
  switch (routeKind)
  {
    case 'native':
      return { ...file, approvals: addFiles(file.approvals, version, files) };
    case 'container':
      return { ...file, containerApprovals: addFiles(file.containerApprovals, version, files) };
  }
};

export const createProgramApprovals = (filePath: string): ProgramApprovals =>
{
  return {
    findApproval: async (version, needed, routeKind) =>
    {
      return findState(await loadApprovalsFile(filePath), version, needed, routeKind);
    },
    saveApproval: async (version, files, routeKind) =>
    {
      return saveJsonFileInPrivateFolder({
        filePath: filePath,
        value: addApproval(await loadApprovalsFile(filePath), version, files, routeKind),
        fileMode: 0o600,
      });
    },
  };
};
