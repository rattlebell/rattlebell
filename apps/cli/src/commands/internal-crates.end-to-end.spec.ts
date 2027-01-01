import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { runSpecBellProcess } from '../testing/bell-process.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { loadSpecPublicToolchain } from '../testing/public-toolchain.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';

// Use the public compiler, or the local one on Apple silicon without a registry or Docker.
const compiler = process.platform === 'darwin' && process.arch === 'arm64' ? process.env['RATTLE_MAC_PATH'] : undefined;

it('keeps the internal crates of the same name apart across a path dependency', { timeout: 20 * 60 * 1000 }, async () =>
{
  const mac = compiler !== undefined && compiler !== '';
  const speaker = buildSpecCrateManifest({
    name: 'acme__speaker',
    root: 'src/main.rt',
    dependencies: { acme__greeting: { path: '../greeting' } },
    rattle: mac ? null : (await loadSpecPublicToolchain()).pin,
  });
  const greeting = buildSpecCrateManifest({ name: 'acme__greeting' });
  const tone = 'crates/tone/src/lib.rt';
  const base = 'pub fn volume() -> u8 { 3 }\n';
  const scaled = 'use acme__greeting as greeting;\n\npub fn volume() -> u8 { greeting::volume() * 4 }\n';
  const root = await createTemporaryFolderOfFiles({
    [`speaker/${MANIFEST_FILE_NAME}`]: JSON.stringify({ ...speaker, private: true }),
    'speaker/src/main.rt': 'use acme__speaker___tone as tone;\n\nfn main() -> u8 { tone::volume() }\n',
    [`speaker/${tone}`]: scaled,
    [`greeting/${MANIFEST_FILE_NAME}`]: JSON.stringify(greeting),
    'greeting/src/lib.rt': 'use acme__greeting___tone as tone;\n\npub fn volume() -> u8 { tone::volume() }\n',
    [`greeting/${tone}`]: base,
  });
  const folder = join(root, 'speaker');
  const home = mac ? await createTemporaryFolder() : null;
  const bell = (...argv: string[]) =>
  {
    return runSpecBellProcess({
      folderPath: folder,
      argv: argv,
      registryUrl: PRODUCTION_ORIGIN,
      homeFolderPath: home,
    });
  };

  const install = mac ? ['install', '--offline'] : ['install'];
  expect(await bell(...install)).toMatchObject({ exitStatus: 0 });

  if (!mac)
  {
    expect(await bell('fetch', '--build-only')).toMatchObject({ exitStatus: 0 });
  }

  const lock = join(folder, LOCKFILE_FILE_NAME);
  const installed = await readFile(lock);
  const options = mac ? ['--target', 'aarch64-darwin', '--compiler', await realpath(compiler)] : [];
  const run = async (volume: number) =>
  {
    for (const mode of [[], ['--release']])
    {
      expect(await bell('run', '--offline', ...options, ...mode)).toMatchObject({
        exitStatus: volume,
        outcome: { ok: true },
      });
    }
  };

  await run(12);

  // The paths and the errors are identical. Only the package tells an editor which file to mark.
  for (const [name, text] of [['greeting', base], ['speaker', scaled]] as const)
  {
    const path = join(root, name, tone);
    await writeFile(path, 'pub fn volume() -> u8 { false }\n');

    const before = await loadSpecFolderContents(root);
    expect(await bell('build', '--check', '--offline', ...options)).toMatchObject({
      exitStatus: 1,
      outcome: {
        ok: false,
        error: {
          code: 'build-failed',
          rejectedSources: {
            projectName: speaker.name,
            errors: [{ crateName: `acme__${name}`, place: { path: tone, line: 1 } }],
          },
        },
      },
    });
    expect(await loadSpecFolderContents(root)).toEqual(before);
    await writeFile(path, text);
  }

  // Each edit leaves the size of the file and every manifest alone. Both builds must take the new value.
  await writeFile(join(root, 'greeting', tone), base.replace('3', '5'));
  await run(20);
  await writeFile(join(folder, tone), scaled.replace('4', '7'));
  await run(35);
  expect(await readFile(lock)).toEqual(installed);
});
