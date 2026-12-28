import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bundleApp } from './bundle-app.ts';
import { formatThirdPartyNoticesFailure } from './third-party-notices.ts';

const previousExitCode = process.exitCode;

let appPath: string;

const writeDependency = async (name: string): Promise<void> =>
{
  const packagePath = join(appPath, 'node_modules', name);

  await mkdir(packagePath, { recursive: true });
  await writeFile(join(packagePath, 'package.json'), JSON.stringify({ name: name, version: '1.0.0', license: 'MIT' }));
  await writeFile(join(packagePath, 'index.js'), `export const name = '${name}';`);
};

const bundleSpecApp = async (): Promise<void> =>
{
  await bundleApp({
    entryPoint: 'main.js',
    outFile: 'dist/app.cjs',
    workingDirectory: appPath,
    noticesPath: join(appPath, 'NOTICES'),
    form: { format: 'cjs', target: 'node24' },
    textConstants: { SPEC_VERSION: '1.2.3' },
  });
};

describe('bundleApp', () =>
{
  beforeEach(async () =>
  {
    process.exitCode = undefined;
    appPath = await realpath(await mkdtemp(join(tmpdir(), 'bundle-app-')));
    await mkdir(join(appPath, 'dist'));
    await writeFile(join(appPath, 'dist', 'stale.js'), '');
    await writeFile(join(appPath, 'NOTICES'), 'stale');
    await writeFile(
      join(appPath, 'main.js'),
      `import { name as first } from 'first';
import { name as second } from 'second';
console.log(first, second, SPEC_VERSION);`,
    );
    await writeDependency('first');
    await writeDependency('second');
  });

  afterEach(async () =>
  {
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
    await rm(appPath, { recursive: true, force: true });
  });

  it('clears the folder of the out file, and writes the bundle and its notices', async () =>
  {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await writeFile(join(appPath, 'node_modules/first/LICENSE'), 'Licence of first');
    await writeFile(join(appPath, 'node_modules/second/LICENSE'), 'Licence of second');

    await bundleSpecApp();

    expect(existsSync(join(appPath, 'dist/stale.js'))).toBe(false);
    expect(await readFile(join(appPath, 'dist/app.cjs'), 'utf8')).toContain('"1.2.3"');

    const notices = await readFile(join(appPath, 'NOTICES'), 'utf8');

    expect(notices).toContain('The bundle app.cjs holds');
    expect(notices).toContain('Licence of first');
    expect(notices).toContain('Licence of second');
    expect(consoleError).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('prints each missing notice, exits with 1, and leaves no notices of an earlier build', async () =>
  {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await bundleSpecApp();

    expect(consoleError.mock.calls).toEqual([
      [formatThirdPartyNoticesFailure({ reason: 'notice-missing', packageId: 'first@1.0.0' })],
      [formatThirdPartyNoticesFailure({ reason: 'notice-missing', packageId: 'second@1.0.0' })],
    ]);
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(appPath, 'NOTICES'))).toBe(false);
  });

  it('leaves no notices of an earlier build where the bundle itself fails', async () =>
  {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await rm(join(appPath, 'node_modules/first'), { recursive: true });

    await expect(bundleSpecApp()).rejects.toThrow('Could not resolve "first"');

    expect(existsSync(join(appPath, 'NOTICES'))).toBe(false);
  });
});
