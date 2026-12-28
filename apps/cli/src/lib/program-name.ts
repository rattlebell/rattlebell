import { basename } from 'node:path';

export const PROGRAM_NAME = 'bell';

const SHORT_PROGRAM_NAME = 'b';

// Every install puts bell under all three names.
export const bellProgramNames = [PROGRAM_NAME, SHORT_PROGRAM_NAME, 'rattlebell'];

// The name a person called bell by, which the texts for that person repeat.
export const findProgramName = (params: {
  env: Record<string, string>;
  // The script Node.js runs, under the name of the link that led to it.
  scriptPath: string;
}): string =>
{
  // Set by the launchers of install.sh and install.ps1, which run the script by its own path.
  const calledAs = params.env['RATTLEBELL_CALLED_AS'] ?? basename(params.scriptPath);

  return calledAs === SHORT_PROGRAM_NAME ? SHORT_PROGRAM_NAME : PROGRAM_NAME;
};
