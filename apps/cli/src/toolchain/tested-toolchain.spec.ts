import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { IndexTestedToolchain, RattleRevision } from '@rattlebell/contract/toolchains';

import type { CommandContext } from '../command.ts';

import { buildToolchainTarball, TOOLCHAIN_FIXTURE_ENTRIES } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { buildTestedToolchainArchivePath } from '@rattlebell/contract/registry-layout';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

import { toolchainInstallCommand, toolchainLsCommand } from '../commands/toolchain.ts';
import { loadLockfile, saveLockfile } from '../lib/lockfile.ts';
import { saveManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { createTestedToolchainStore } from '../lib/toolchain-store.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import { SPEC_LOCKED_TOOLCHAIN, SPEC_RATTLE } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { specIndexTestedToolchain } from '../testing/tested-toolchain.ts';
import { parseToolchainChoice, toLockedTestedToolchain } from './tested-toolchain.ts';

const OTHER_RATTLE = rattleRevisionSchema.parse('c'.repeat(40));

const buildArchive = (portText: string): Buffer =>
{
  return buildToolchainTarball([
    ...TOOLCHAIN_FIXTURE_ENTRIES,
    { path: 'port/bin/lower', type: 'File', mode: 0o755, body: portText },
  ]);
};

const servedArchives = new Map<string, Buffer>();

// A listed tested toolchain whose archive the registry serves.
const serveTestedToolchain = (params: { rattle: RattleRevision; portText: string; }): IndexTestedToolchain =>
{
  const archive = buildArchive(params.portText);
  const toolchain: IndexTestedToolchain = {
    ...specIndexTestedToolchain,
    rattle: params.rattle,
    integrity: computeIntegrity(archive),
    sizeBytes: archive.length,
  };

  servedArchives.set(buildTestedToolchainArchivePath(toolchain), archive);

  return toolchain;
};

const answerIndex = (testedToolchains: IndexTestedToolchain[]): void =>
{
  fakeRegistry.answerRoute('GET /api/v1/toolchains', [
    buildJsonAnswer(200, { toolchains: [], testedToolchains: testedToolchains }),
  ]);
};

const fetchRegistry = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
{
  const archive = servedArchives.get(new URL(input instanceof Request ? input.url : input).pathname);

  return archive === undefined ? fakeRegistry.fetch(input, init) : Promise.resolve(new Response(archive));
};

// A project that pins the commit; without a manifest the folder is no project.
const setUpContext = async (params: {
  pin: RattleRevision | null;
  lockfile: Lockfile | null;
  isProject?: boolean;
}): Promise<CommandContext> =>
{
  const folderPath = await createTemporaryFolder();

  if (params.isProject ?? true)
  {
    const manifest = manifestSchema.parse({
      name: 'app',
      version: '1.0.0',
      description: 'The application of the spec.',
      license: 'MIT',
      rattle: params.pin,
    });

    expect(await saveManifest({ folderPath: folderPath, manifest: manifest })).toMatchObject({ success: true });
  }

  if (params.lockfile !== null)
  {
    expect(await saveLockfile({ projectFolderPath: folderPath, lockfile: params.lockfile }))
      .toMatchObject({ success: true });
  }

  return buildSpecCommandContextFromFetch({
    cwd: folderPath,
    env: {},
    fetch: fetchRegistry,
    store: createPackageStore('/nowhere/store'),
    testedToolchains: createTestedToolchainStore(await createTemporaryFolder()),
    report: () => undefined,
  });
};

const runInstall = (
  context: CommandContext,
  params: { positionals?: string[]; frozen?: boolean; isProofKitRequested?: boolean; } = {},
): ReturnType<typeof toolchainInstallCommand.run> =>
{
  return toolchainInstallCommand.run({
    options: {
      'target': 'aarch64-darwin',
      'proof-kit': params.isProofKitRequested ?? false,
      'frozen-lockfile': params.frozen ?? null,
    },
    positionals: params.positionals ?? [],
  }, context);
};

const loadLockfileValue = async (context: CommandContext): Promise<Lockfile | null> =>
{
  const lockfile = await loadLockfile(context.cwd);

  return lockfile.success ? lockfile.value : null;
};

describe('parseToolchainChoice', () =>
{
  it.each([
    { targetText: null, choice: { kind: 'verified' } },
    { targetText: 'x86_64-linux', choice: { kind: 'verified' } },
    { targetText: 'aarch64-darwin', choice: { kind: 'tested', target: 'aarch64-darwin' } },
  ])('reads the target $targetText', (testCase) =>
  {
    expect(parseToolchainChoice(testCase.targetText)).toEqual({ success: true, value: testCase.choice });
  });

  it('answers invalid-request with every target for another text', () =>
  {
    const choice = parseToolchainChoice('arm64');

    expect(choice).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(choice.success ? '' : choice.error.fix).toContain('x86_64-linux or aarch64-darwin');
  });
});

describe('bell toolchain install --target aarch64-darwin', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    servedArchives.clear();
  });

  it('installs the listed toolchain of the pinned commit and locks it beside the verified one', async () =>
  {
    const other = serveTestedToolchain({ rattle: OTHER_RATTLE, portText: 'other' });
    const wanted = serveTestedToolchain({ rattle: SPEC_RATTLE, portText: 'wanted' });
    answerIndex([other, wanted]);
    const lockfile: Lockfile = { formatVersion: 1, toolchain: SPEC_LOCKED_TOOLCHAIN, packages: {} };
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: lockfile });
    const manifestPath = join(context.cwd, 'rattlebell.json');
    const manifestText = await readFile(manifestPath, 'utf8');

    const installed = await runInstall(context);
    const locked = toLockedTestedToolchain(wanted);
    const portProgramPath = join(context.testedToolchains.getFolderPath(locked), 'port/bin/lower');

    expect(installed).toMatchObject({ success: true, value: { testedToolchain: locked, installed: true } });
    expect(await loadLockfileValue(context)).toEqual({ ...lockfile, testedToolchain: locked });
    expect(await readFile(manifestPath, 'utf8')).toBe(manifestText);
    expect((await stat(portProgramPath)).mode & 0o111).not.toBe(0);

    const text = installed.success ? toolchainInstallCommand.text(installed.value) : '';

    expect(text).toContain('tested, not proved');
    expect(text).toContain('The proofs of the port end at MIR');
    expect(text).toContain('900 passed, 20 failed, 20 skipped');
    expect(text).toContain('One build gave the archive');
  });

  it('installs the locked toolchain, without the index, though a newer one is listed', async () =>
  {
    const locked = toLockedTestedToolchain(serveTestedToolchain({ rattle: SPEC_RATTLE, portText: 'locked' }));
    const lockfile: Lockfile = { formatVersion: 1, testedToolchain: locked, packages: {} };
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: lockfile });

    const installed = await runInstall(context, { frozen: true });

    expect(installed).toEqual({
      success: true,
      value: { testedToolchain: locked, installed: true, grounds: null },
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(await loadLockfileValue(context)).toEqual(lockfile);
  });

  it('replaces the locked toolchain once the project pins another commit', async () =>
  {
    const old = toLockedTestedToolchain(serveTestedToolchain({ rattle: OTHER_RATTLE, portText: 'old' }));
    const wanted = serveTestedToolchain({ rattle: SPEC_RATTLE, portText: 'wanted' });
    answerIndex([wanted]);
    const context = await setUpContext({
      pin: SPEC_RATTLE,
      lockfile: { formatVersion: 1, testedToolchain: old, packages: {} },
    });

    expect(await runInstall(context)).toMatchObject({ success: true });
    expect((await loadLockfileValue(context))?.testedToolchain).toEqual(toLockedTestedToolchain(wanted));
  });

  it('answers lockfile-frozen when a frozen lockfile locks none, and downloads nothing', async () =>
  {
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: { formatVersion: 1, packages: {} } });

    expect(await runInstall(context, { frozen: true })).toMatchObject({
      success: false,
      error: { code: 'lockfile-frozen' },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('keeps the commit of the arguments in the fix of a frozen lockfile', async () =>
  {
    const context = await setUpContext({ pin: null, lockfile: { formatVersion: 1, packages: {} } });
    const installed = await runInstall(context, { frozen: true, positionals: [OTHER_RATTLE] });

    expect(installed.success ? '' : installed.error.fix).toContain(
      `bell toolchain install --target aarch64-darwin ${OTHER_RATTLE} --no-frozen-lockfile`,
    );
  });

  it('answers integrity-mismatch for other bytes and leaves the lockfile as it is', async () =>
  {
    const wanted = serveTestedToolchain({ rattle: SPEC_RATTLE, portText: 'wanted' });
    servedArchives.set(buildTestedToolchainArchivePath(wanted), buildArchive('forged'));
    answerIndex([wanted]);
    const lockfile: Lockfile = { formatVersion: 1, packages: {} };
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: lockfile });

    expect((await runInstall(context)).success).toBe(false);
    expect(await context.testedToolchains.has(toLockedTestedToolchain(wanted))).toBe(false);
    expect(await loadLockfileValue(context)).toEqual(lockfile);
  });

  it('answers toolchain-not-found when no tested toolchain stands on the pinned commit', async () =>
  {
    answerIndex([serveTestedToolchain({ rattle: OTHER_RATTLE, portText: 'other' })]);
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: null });

    expect(await runInstall(context)).toMatchObject({ success: false, error: { code: 'toolchain-not-found' } });
  });

  it('answers invalid-request for a commit other than the pin', async () =>
  {
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: null });

    expect(await runInstall(context, { positionals: [OTHER_RATTLE] })).toMatchObject({
      success: false,
      error: { code: 'invalid-request' },
    });
  });

  it('answers invalid-request with --proof-kit', async () =>
  {
    const context = await setUpContext({ pin: SPEC_RATTLE, lockfile: null });

    expect(await runInstall(context, { isProofKitRequested: true })).toMatchObject({
      success: false,
      error: { code: 'invalid-request' },
    });
  });

  it('installs into the store alone outside a project', async () =>
  {
    const wanted = serveTestedToolchain({ rattle: SPEC_RATTLE, portText: 'wanted' });
    answerIndex([wanted]);
    const context = await setUpContext({ pin: null, lockfile: null, isProject: false });

    expect(await runInstall(context)).toMatchObject({ success: true });
    expect(await context.testedToolchains.has(toLockedTestedToolchain(wanted))).toBe(true);
    expect(await loadLockfileValue(context)).toBeNull();
  });
});

describe('bell toolchain ls with tested toolchains', () =>
{
  it('lists them apart from the verified ones, with their port, their grounds, and the locked state', async () =>
  {
    servedArchives.clear();
    const listed = serveTestedToolchain({ rattle: SPEC_RATTLE, portText: 'listed' });
    const locked = toLockedTestedToolchain(listed);
    answerIndex([listed]);
    const context = await setUpContext({
      pin: SPEC_RATTLE,
      lockfile: { formatVersion: 1, testedToolchain: locked, packages: {} },
    });

    const outcome = await toolchainLsCommand.run({ options: {}, positionals: [] }, context);

    expect(outcome).toMatchObject({
      success: true,
      value: {
        toolchains: [],
        testedToolchains: [{
          ...locked,
          proofReach: 'mir',
          buildEvidence: 'single-build',
          installed: false,
          locked: true,
        }],
      },
    });
    expect(outcome.success ? toolchainLsCommand.text(outcome.value).split('\n') : []).toEqual([
      'The registry has not verified a toolchain of Rattle yet.',
      '',
      'Tested toolchains, each from a port of Rattle. What they build is tested, not proved, and never counts as accepted:',
      `${SPEC_RATTLE}  2026-12-23  aarch64-darwin  not installed  locked`,
      `  Port: ${locked.port.repository} at ${locked.port.commit}, under GPL-3.0-only.`,
      '  The proofs of the port end at MIR, the intermediate code of the compiler. No proof covers the steps from MIR to the executable.',
      '  Test programs of the port: 900 passed, 20 failed, 20 skipped.',
      '  One build gave the archive, and no second build confirms its bytes.',
    ]);
  });
});
