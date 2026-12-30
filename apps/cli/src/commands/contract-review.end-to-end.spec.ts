import { expect, it } from 'vitest';

import { createRegistryClient } from '@rattlebell/contract/client';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

import { findNewestProvingToolchainPin } from '../resolve/toolchain-lock.ts';
import { runSpecBellProcess } from '../testing/bell-process.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { loadSpecFolderContents } from '../testing/folder-contents.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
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
  const registry = createRegistryClient({ baseUrl: PRODUCTION_ORIGIN, fetch: fetch, token: null });
  const { toolchains } = getSpecValue(await registry.toolchains.getToolchainList({}));
  const pin = findNewestProvingToolchainPin(toolchains);

  if (pin === null)
  {
    throw new Error('The public registry lists no toolchain that proves.');
  }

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
