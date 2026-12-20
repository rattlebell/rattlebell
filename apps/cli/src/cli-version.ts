import { readFile } from 'node:fs/promises';

export const loadCliVersion = async (): Promise<string> =>
{
  // The bundle in dist/ and this file in src/ both sit one folder below package.json.
  const text = await readFile(new URL('../package.json', import.meta.url), 'utf8');
  const packageJson: unknown = JSON.parse(text);

  if (
    typeof packageJson !== 'object' || packageJson === null || !('version' in packageJson)
    || typeof packageJson.version !== 'string'
  )
  {
    throw new Error('The package.json of bell holds no version.');
  }

  return packageJson.version;
};
