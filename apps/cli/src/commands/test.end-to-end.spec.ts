import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { runSpecBellProcess } from '../testing/bell-process.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { loadSpecPublicToolchain } from '../testing/public-toolchain.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';

// The compiler runs test functions one target at a time. bell starts a second command for the examples.
// A failed library can stop both the later targets of the first command and the second command itself.
const library = `/// \`\`\`
/// assert_eq!(acme__bells::volume(), 1);
/// \`\`\`
pub fn volume() -> u8 { 1 }

#[test]
#[ignore]
fn fails_first() { assert_eq!(volume(), 0); }

#[test]
#[ignore]
fn fails_second() { assert_eq!(volume(), 2); }
`;

it('finishes a failing test target and omits later targets only on request', { timeout: 20 * 60 * 1000 }, async () =>
{
  const { pin } = await loadSpecPublicToolchain();
  const manifest = buildSpecCrateManifest({ name: 'acme__bells', root: 'src/lib.rt', rattle: pin });
  const folder = await createTemporaryFolderOfFiles({
    [MANIFEST_FILE_NAME]: JSON.stringify({ ...manifest, private: true }),
    'src/lib.rt': library,
    'tests/later.rt': '#[test]\nfn smoke() {}\n',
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
  expect(await bell('fetch', '--build-only')).toMatchObject({ exitStatus: 0 });

  const args = ['test', '--offline', '--jobs', '1', '--include-ignored'];

  expect(await bell(...args)).toMatchObject({
    exitStatus: 2,
    outcome: { ok: true, result: { counts: { passed: 2, failed: 2, leftOut: 0 } } },
  });

  const report = join(await createTemporaryFolder(), 'tests.xml');
  const failure = { target: { kind: 'library' }, outcome: 'failed' };

  expect(await bell(...args, '--fail-fast', '--junit', report)).toMatchObject({
    exitStatus: 2,
    outcome: {
      ok: true,
      result: {
        failFast: true,
        counts: { passed: 0, failed: 2, leftOut: 0 },
        tests: [failure, failure],
        junitFile: report,
      },
    },
  });
  const text = await readFile(report, 'utf8');

  expect(text).toContain('<testsuites tests="2" failures="2"');
  expect(text).toContain('fails_first');
  expect(text).toContain('fails_second');
  expect(text).not.toContain('smoke');

  // A name exclusion also leaves out the examples.
  expect(await bell(...args, '--fail-fast', '--skip', 'fails_')).toMatchObject({
    exitStatus: 0,
    outcome: {
      ok: true,
      result: {
        counts: { passed: 1, failed: 0, leftOut: 0 },
        tests: [{ target: { kind: 'test-file', name: 'later' }, name: 'smoke' }],
      },
    },
  });

  // By default both failures are ignored and the examples still run.
  expect(await bell('test', '--offline', '--fail-fast')).toMatchObject({
    exitStatus: 0,
    outcome: { ok: true, result: { counts: { passed: 2, failed: 0, leftOut: 2 } } },
  });
});
