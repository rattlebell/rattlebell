import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { strengthCommandJsonDocumentSchema } from '@rattlebell/contract/strength-command';
import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

import { runSpecBellProcess } from '../testing/bell-process.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { loadSpecPublicToolchain } from '../testing/public-toolchain.ts';
import { createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';

// Two private checkouts of the same version. The real compiler reads each contract, and the same change to the
// body shows what the loss of one clause means. Ask which outcomes the caller can rely on, too.
// Only the toolchain comes from the public registry.
const exact = `pub fn volume() -> u8
    ensures small { result < 3 }
    ensures exact { result ≡ 1 }
{
    1
}
`;
const loose = exact.replace('    ensures exact { result ≡ 1 }\n', '');

const runBell = (folderPath: string, ...argv: string[]) =>
{
  return runSpecBellProcess({
    folderPath: folderPath,
    argv: argv,
    registryUrl: PRODUCTION_ORIGIN,
    homeFolderPath: null,
  });
};

const installPair = async () =>
{
  const { pin } = await loadSpecPublicToolchain();
  const manifest = buildSpecCrateManifest({ name: 'bells', root: 'src/lib.rt', rattle: pin });
  const install = async (source: string): Promise<string> =>
  {
    const folder = await createTemporaryFolderOfFiles({
      [MANIFEST_FILE_NAME]: JSON.stringify({ ...manifest, private: true }),
      [PROOFS_ROOT_PATH]: DEFAULT_TACTIC_PROOFS_TEXT,
      'src/lib.rt': source,
    });

    expect(await runBell(folder, 'install')).toMatchObject({ exitStatus: 0 });

    return folder;
  };

  return { before: await install(exact), after: await install(loose) };
};

it('locates an uncontracted function without asking the proof kit', { timeout: 5 * 60 * 1000 }, async () =>
{
  const { pin } = await loadSpecPublicToolchain();
  const manifest = buildSpecCrateManifest({ name: 'bells', root: 'src/lib.rt', rattle: pin });
  const source = exact + 'pub fn level() -> u8 { 1 }\n';
  const folder = await createTemporaryFolderOfFiles({
    [MANIFEST_FILE_NAME]: JSON.stringify({ ...manifest, private: true }),
    'src/lib.rt': source,
  });

  expect(await runBell(folder, 'install')).toMatchObject({ exitStatus: 0 });
  expect(await runBell(folder, 'fetch', '--build-only')).toMatchObject({ exitStatus: 0 });

  const report = join(folder, 'reports', 'contracts.sarif');
  const run = await runBell(folder, 'docs', '--contract-coverage', '--fail-on-missing', '--sarif', report, '--offline');

  expect(run).toMatchObject({
    exitStatus: 2,
    outcome: {
      ok: true,
      result: {
        sarifFile: report,
        coverage: { total: 2, withClauses: 1, withoutClauses: 1, incomplete: 0 },
        gaps: [{ path: 'bells::level', reason: 'no-clauses' }],
      },
    },
  });
  expect(parseJsonText(await readFile(report, 'utf8'))).toMatchObject({
    runs: [{
      properties: { total: 2, exitStatus: 2 },
      results: [{
        ruleId: 'missing-contract',
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: 'src/lib.rt' },
            region: { startLine: 7, startColumn: 1 },
          },
        }],
      }],
    }],
  });
  expect(await readFile(join(folder, 'src/lib.rt'), 'utf8')).toBe(source);
});

it('finds a weaker contract and the change it lets through', { timeout: 20 * 60 * 1000 }, async () =>
{
  const { before, after } = await installPair();
  const original = await loadSpecFolderContents(before);
  const updated = await loadSpecFolderContents(after);

  expect(await runBell(after, 'diff', '--against', before, '--fail-on-weaker')).toMatchObject({
    exitStatus: 2,
    outcome: {
      ok: true,
      result: {
        changes: [{ path: 'bells::volume', tier: 'weaker', detail: { kind: 'part-removed' } }],
        projectFolders: { before: before, after: after },
        versionRaise: null,
      },
    },
  });

  // One change replaces the body with zero. The other changes its one to two.
  const args = ['mutate', '--shard', '2/2'];
  const edit = { functionPath: 'bells::volume', kind: 'constant', original: '1', replacement: '2' };

  expect(await runBell(after, ...args, '--list', '--offline')).toMatchObject({
    exitStatus: 0,
    outcome: { ok: true, result: { listed: true, mutants: [edit] } },
  });

  for (const [folder, state, status] of [[before, 'caught', 0], [after, 'survived', 2]] as const)
  {
    expect(await runBell(folder, ...args, '--fail-on-survivors')).toMatchObject({
      exitStatus: status,
      outcome: { ok: true, result: { stoppedBy: null, mutants: [{ ...edit, outcome: { state: state } }] } },
    });
  }

  for (const [folder, verdict, status] of [[before, 'fixed', 0], [after, 'loose', 2]] as const)
  {
    expect(await runBell(folder, 'strength', 'volume', '--fail-on-loose', '--offline')).toMatchObject({
      exitStatus: status,
      outcome: {
        ok: true,
        result: {
          functions: [{
            name: 'volume',
            place: { path: 'src/lib.rt', line: 1, column: 1 },
            verdict: verdict,
            markedLoose: null,
          }],
        },
      },
    });
  }

  expect(await loadSpecFolderContents(before)).toEqual(original);
  expect(await loadSpecFolderContents(after)).toEqual(updated);
});

// Start with an existing tactic in the internal crate only. Check both verdicts in the same compiler run
// and make sure only the function with two possible results appears in the review report.
it('fills a missing proof root and reports the loose contract offline', { timeout: 20 * 60 * 1000 }, async () =>
{
  const { pin } = await loadSpecPublicToolchain();
  const manifest = buildSpecCrateManifest({ name: 'bells', root: 'src/lib.rt', rattle: pin });
  const source = exact + loose.replace('volume', 'level');
  const existing = DEFAULT_TACTIC_PROOFS_TEXT + '\n';
  const internalProof = `crates/codec/${PROOFS_ROOT_PATH}`;
  const folder = await createTemporaryFolderOfFiles({
    [MANIFEST_FILE_NAME]: JSON.stringify({ ...manifest, private: true }),
    'src/lib.rt': source,
    'crates/codec/src/lib.rt': 'pub fn act() {}\n',
    [internalProof]: existing,
  });

  expect(await runBell(folder, 'install')).toMatchObject({ exitStatus: 0 });
  expect(await runBell(folder, 'fetch')).toMatchObject({ exitStatus: 0 });

  const report = join(folder, 'reports', 'strength.sarif');
  const check = await runBell(
    folder,
    'strength',
    'volume',
    'level',
    '--default-tactic',
    '--fail-on-loose',
    '--sarif',
    report,
    '--offline',
  );

  const outcome = strengthCommandJsonDocumentSchema.parse(check.outcome);

  expect(check.exitStatus).toBe(2);
  expect(outcome).toMatchObject({ ok: true, result: { sarifFile: report } });
  expect(outcome.ok ? outcome.result.functions : []).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'volume', verdict: 'fixed' }),
    expect.objectContaining({ name: 'level', verdict: 'loose' }),
  ]));
  expect(await readFile(join(folder, PROOFS_ROOT_PATH), 'utf8')).toBe(DEFAULT_TACTIC_PROOFS_TEXT);
  expect(await readFile(join(folder, internalProof), 'utf8')).toBe(existing);
  expect(await readFile(join(folder, 'src/lib.rt'), 'utf8')).toBe(source);
  expect(parseJsonText(await readFile(report, 'utf8'))).toMatchObject({
    version: '2.1.0',
    runs: [{
      properties: { functions: 2, exitStatus: 2 },
      results: [{
        ruleId: 'loose-contract',
        level: 'error',
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: 'src/lib.rt' },
            region: { startLine: 7, startColumn: 1 },
          },
        }],
      }],
    }],
  });
});
