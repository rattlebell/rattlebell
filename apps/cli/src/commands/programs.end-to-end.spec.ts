import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { runSpecBellProcess } from '../testing/bell-process.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { loadSpecPublicToolchain } from '../testing/public-toolchain.ts';
import { createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';

const source = `fn volume() -> u8 { 17 }

fn main() -> u8 { volume() }

#[test]
fn checks_volume() {
    assert_eq!(volume(), 17);
}
`;

// Both the root and a sibling fail to compile. A second compiler call to locate an error must pick the
// same program as the first, even where an earlier program fails for exactly the same reason.
it('checks and tests one program offline beside two broken ones', { timeout: 20 * 60 * 1000 }, async () =>
{
  const { pin } = await loadSpecPublicToolchain();
  const manifest = buildSpecCrateManifest({ name: 'acme__bells', root: 'src/main.rt', rattle: pin });
  const broken = 'fn main() -> u8 { false }\n';
  const programPath = 'bins/serve/src/main.rt';
  const siblingPath = 'bins/2048/src/main.rs';
  const folder = await createTemporaryFolderOfFiles({
    [MANIFEST_FILE_NAME]: JSON.stringify({ ...manifest, private: true }),
    'src/main.rt': broken,
    [siblingPath]: broken,
    [programPath]: source,
  });
  const bell = (...argv: string[]) =>
  {
    return runSpecBellProcess({
      folderPath: folder,
      argv: argv,
      registryUrl: PRODUCTION_ORIGIN,
      homeFolderPath: null,
    });
  };

  expect(await bell('install')).toMatchObject({ exitStatus: 0 });
  expect(await bell('fetch', '--build-only')).toMatchObject({
    exitStatus: 0,
    outcome: { ok: true, result: { isBuildOnly: true, toolchain: { proofKit: null } } },
  });

  const files = await loadSpecFolderContents(folder);

  expect(await bell('build', '--offline', '--check', '--release', '--bin', 'serve')).toMatchObject({
    exitStatus: 0,
    outcome: {
      ok: true,
      result: { checkOnly: true, mode: 'release', selectedProgram: 'serve', programs: [], outputPath: null },
    },
  });
  expect(await bell('build', '--offline', '--check', '--bin', '2048')).toMatchObject({
    exitStatus: 1,
    outcome: {
      ok: false,
      error: {
        code: 'build-failed',
        rejectedSources: {
          projectName: manifest.name,
          errors: [{ crateName: manifest.name, place: { path: siblingPath, line: 1 } }],
        },
      },
    },
  });

  const target = { kind: 'program', name: 'serve' };
  const test = () => bell('test', '--offline', '--release', '--bin', target.name, '--fail-on-empty');

  expect(await test()).toMatchObject({
    exitStatus: 0,
    outcome: {
      ok: true,
      result: { release: true, target: target, tests: [{ target: target, name: 'checks_volume', outcome: 'passed' }] },
    },
  });
  expect(await loadSpecFolderContents(folder)).toEqual(files);

  // The same selection must pick up the changed source. A failed assertion is a test result with its own location.
  await writeFile(join(folder, programPath), source.replace('{ 17 }', '{ 19 }'));
  const edited = await loadSpecFolderContents(folder);

  expect(await test()).toMatchObject({
    exitStatus: 2,
    outcome: {
      ok: true,
      result: {
        release: true,
        tests: [{
          target: target,
          name: 'checks_volume',
          outcome: 'failed',
          failure: { crateName: manifest.name, place: { path: programPath, line: 7 } },
        }],
      },
    },
  });
  expect(await loadSpecFolderContents(folder)).toEqual(edited);
});
