import type { RunFolders } from '../proof-system.ts';

import { z } from 'zod';

// Where a run stands, for bell on this machine and for the programs of the toolchain, which name the same folders
// otherwise where they run in a container.

export const toolPathSchema = z.string().brand<'ToolPath'>();

// An absolute path as a program of the toolchain names it. It can name nothing on this machine.
export type ToolPath = z.infer<typeof toolPathSchema>;

// How one side names a path below a folder: join of node:path for this machine, joinToolPath for the tool.
export type JoinPath<TPath extends string> = (folderPath: TPath, relativePath: string) => TPath;

// By a slash, which every system reads.
export const joinToolPath: JoinPath<ToolPath> = (folderPath, relativePath) =>
{
  return toolPathSchema.parse(`${folderPath}/${relativePath}`);
};

// The folders below the work folder of a run. The tool writes to no other place.
export type ToolFolders<TPath extends string = string> = {
  workFolderPath: TPath;
  projectFolderPath: TPath;
  targetFolderPath: TPath;
  // Where the tool keeps its cache and its seal of the proof kit, which make a later run faster.
  homeFolderPath: TPath;
  temporaryFolderPath: TPath;
  // The unpacked files of the built crates a proof takes, with its orders.
  builtCratesFolderPath: TPath;
};

export const getToolFolders = <TPath extends string>(
  workFolderPath: TPath,
  joinPath: JoinPath<TPath>,
): ToolFolders<TPath> =>
{
  return {
    workFolderPath: workFolderPath,
    projectFolderPath: joinPath(workFolderPath, 'project'),
    targetFolderPath: joinPath(workFolderPath, 'target'),
    homeFolderPath: joinPath(workFolderPath, 'home'),
    temporaryFolderPath: joinPath(workFolderPath, 'temporary'),
    builtCratesFolderPath: joinPath(workFolderPath, 'built'),
  };
};

// Where a container shows the two folders of every run.
export type ContainerFolders = {
  toolchainFolderPath: string;
  workFolderPath: string;
};

type ToolPlaces = {
  toolchainFolderPath: ToolPath;
  folders: ToolFolders<ToolPath>;
};

// The places of a run as the programs of the toolchain name them.
export const getToolPlaces = (host: { containerFolders: ContainerFolders | null; }, run: RunFolders): ToolPlaces =>
{
  const { toolchainFolderPath, workFolderPath } = host.containerFolders ?? {
    toolchainFolderPath: run.toolchain.folderPath,
    workFolderPath: run.workFolderPath,
  };

  return {
    toolchainFolderPath: toolPathSchema.parse(toolchainFolderPath),
    folders: getToolFolders(toolPathSchema.parse(workFolderPath), joinToolPath),
  };
};
