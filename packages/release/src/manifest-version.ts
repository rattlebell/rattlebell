import { readFile } from 'node:fs/promises';

export const loadManifestVersion = async (manifestPath: string): Promise<string> =>
{
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));

  if (
    typeof manifest !== 'object' || manifest === null || !('version' in manifest)
    || typeof manifest.version !== 'string'
  )
  {
    throw new Error(`${manifestPath} holds no version as a string.`);
  }

  return manifest.version;
};
