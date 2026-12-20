import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CommandContext, CommandEvent } from '../command.ts';

import { createCredentialsStore } from '../lib/credentials.ts';
import { loadManifest } from '../lib/project.ts';
import { buildRegistryClient } from '../lib/registry.ts';
import { createPackageStore } from '../lib/store.ts';
import { createToolchainStore } from '../lib/toolchain-store.ts';
import { SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { initCommand } from './init.ts';

const buildSpecContext = (cwd: string, events: CommandEvent[]): CommandContext =>
{
  const registryUrl = 'https://rattlebell.com';

  return {
    cwd: cwd,
    env: {},
    registryUrl: registryUrl,
    registry: buildRegistryClient({ registryUrl: registryUrl, fetch: fetch }, null),
    token: null,
    fetch: fetch,
    credentials: createCredentialsStore('/nowhere/credentials.json'),
    store: createPackageStore('/nowhere/store'),
    toolchains: createToolchainStore('/nowhere/toolchains'),
    host: SPEC_SUPPORTED_HOST,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    report: (event) =>
    {
      events.push(event);
    },
  };
};

const runSpecInit = async (cwd: string): Promise<Awaited<ReturnType<typeof initCommand.run>>> =>
{
  return await initCommand.run({ options: {}, positionals: [] }, buildSpecContext(cwd, []));
};

const createSpecProjectFolder = async (name: string): Promise<string> =>
{
  const folderPath = join(await createTemporaryFolder(), name);

  await mkdir(folderPath);

  return folderPath;
};

describe('bell init', () =>
{
  it('writes a manifest that loadManifest reads and answers its path, name, and version', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');

    expect(await runSpecInit(folderPath)).toEqual({
      success: true,
      value: { manifestPath: join(folderPath, 'rattlebell.json'), name: 'my_thing', version: '0.1.0' },
    });

    const manifest = await loadManifest(folderPath);

    expect(manifest.success && manifest.value.name).toBe('my_thing');
    expect(manifest.success && manifest.value.description).toBe('The package my_thing.');
    expect(manifest.success && manifest.value.license).toBe('MIT');
  });

  it('answers manifest-exists and leaves an existing rattlebell.json unchanged', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const manifestPath = join(folderPath, 'rattlebell.json');
    const text = '{ "not": "a manifest" ';

    await writeFile(manifestPath, text);

    const outcome = await runSpecInit(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('manifest-exists');
    expect(outcome.success === false && outcome.error.message).toContain(manifestPath);
    expect(await readFile(manifestPath, 'utf8')).toBe(text);
  });

  it('answers invalid-package-name for a folder whose name is no crate name and writes nothing', async () =>
  {
    const folderPath = await createSpecProjectFolder('My-Thing');

    const outcome = await runSpecInit(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-package-name');
    expect(outcome.success === false && outcome.error.fix).toContain('my_thing');
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('reports through context.report only and writes nothing to the terminal', async () =>
  {
    const folderPath = await createSpecProjectFolder('my_thing');
    const events: CommandEvent[] = [];
    const spies = [
      vi.spyOn(process.stdout, 'write'),
      vi.spyOn(process.stderr, 'write'),
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'warn'),
    ];

    try
    {
      const outcome = await initCommand.run({ options: {}, positionals: [] }, buildSpecContext(folderPath, events));

      expect(outcome.success).toBe(true);

      for (const spy of spies)
      {
        expect(spy).not.toHaveBeenCalled();
      }

      expect(events).toEqual([]);
    }
    finally
    {
      for (const spy of spies)
      {
        spy.mockRestore();
      }
    }
  });
});
