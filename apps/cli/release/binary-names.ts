import { bellProgramNames, PROGRAM_NAME } from '../src/lib/program-name.ts';

// The words a person reads in place of those of Node.js.
const systemNames: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macos', win32: 'windows' };

// Its name holds no version, so the URL of the latest release never changes.
export const buildBinaryArchiveName = (platform: NodeJS.Platform, architecture: string): string =>
{
  const systemName = systemNames[platform] ?? platform;

  return `${PROGRAM_NAME}-${systemName}-${architecture}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
};

export const buildExecutableName = (platform: NodeJS.Platform): string =>
{
  return platform === 'win32' ? `${PROGRAM_NAME}.exe` : PROGRAM_NAME;
};

export type OtherProgram = {
  name: string;
  fileName: string;
};

// The other names of bell, each with the file beside the executable that starts it under that name.
export const listOtherPrograms = (platform: NodeJS.Platform): OtherProgram[] =>
{
  return bellProgramNames
    .filter((name) => name !== PROGRAM_NAME)
    .map((name) =>
    {
      return { name: name, fileName: platform === 'win32' ? `${name}.cmd` : name };
    });
};
