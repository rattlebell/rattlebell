import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { inject } from 'postject';

const buildBlob = async (mainPath: string): Promise<Buffer> =>
{
  const workFolderPath = await mkdtemp(join(tmpdir(), 'node-binary-'));

  try
  {
    const configPath = join(workFolderPath, 'config.json');
    const blobPath = join(workFolderPath, 'main.blob');
    const config = {
      main: resolve(mainPath),
      output: blobPath,
      disableExperimentalSEAWarning: true,
      useCodeCache: true,
    };

    await writeFile(configPath, JSON.stringify(config));
    execFileSync(process.execPath, ['--experimental-sea-config', configPath], { stdio: 'inherit' });

    return await readFile(blobPath);
  }
  finally
  {
    await rm(workFolderPath, { recursive: true, force: true });
  }
};

// The injection breaks the signature Node.js ships with. Its Linux builds carry none.
const removeSignature = (executablePath: string): void =>
{
  if (process.platform === 'darwin')
  {
    execFileSync('codesign', ['--remove-signature', executablePath], { stdio: 'inherit' });
  }

  if (process.platform === 'win32')
  {
    execFileSync('signtool', ['remove', '/s', executablePath], { stdio: 'inherit' });
  }
};

// Makes one executable of the running Node.js and a bundled CommonJS script, for the system it runs on.
export const packNodeBinary = async (params: {
  mainPath: string;
  outputPath: string;
}): Promise<void> =>
{
  const blob = await buildBlob(params.mainPath);

  await copyFile(process.execPath, params.outputPath);
  // An installed Node.js may be read-only, and its copy with it.
  await chmod(params.outputPath, 0o755);
  removeSignature(params.outputPath);

  // Node.js looks for its script under these names.
  await inject(params.outputPath, 'NODE_SEA_BLOB', blob, {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    machoSegmentName: 'NODE_SEA',
  });

  // macOS on arm64 starts no executable without a signature; an ad hoc one is enough.
  if (process.platform === 'darwin')
  {
    execFileSync('codesign', ['--sign', '-', params.outputPath], { stdio: 'inherit' });
  }
};
