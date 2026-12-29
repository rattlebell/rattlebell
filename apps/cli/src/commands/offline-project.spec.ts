import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecCheckout } from '../testing/locked-project.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';

import { COMPILERS_FOLDER_NAME } from '../lib/compiler-store.ts';
import { deleteFolderTree } from '../lib/file-system.ts';
import { STORE_FOLDER_NAME } from '../lib/store.ts';
import { SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { runSpecBellWith } from '../testing/command-run.ts';
import { SPEC_COMPILER_TEXT } from '../testing/compiler-release.ts';
import { createSpecCheckout, serveSpecLockedApp, specLockedAppManifest } from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { serveSpecPackage } from '../testing/served-answers.ts';

const cutNetwork = vi.fn<typeof fetch>(() =>
{
  throw new Error('The network is cut.');
});

// Each runs the whole of bell in the project, with the arguments as a person types them.
type RunnableSpecCheckout = SpecCheckout & {
  runOnline: (argv: string[]) => Promise<SpecBellRun>;
  runWithoutNetwork: (argv: string[]) => Promise<SpecBellRun>;
};

const waivingAppManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { shapes: '^1.0.0' },
  unsafeDependencies: { geometry: '^1.0.0' },
  rattle: SPEC_PIN,
});

const advisoryOptions = ['--summary', 'Loses a corner.', '--affected', '*', '--severity', 'high', '--yes'];

const createRunnableSpecCheckout = async (
  manifest: ProjectManifest = specLockedAppManifest,
): Promise<RunnableSpecCheckout> =>
{
  const checkout = await createSpecCheckout({ manifest: manifest });

  const buildRun = (runFetch: typeof fetch) =>
  {
    return (argv: string[]): Promise<SpecBellRun> =>
    {
      return runSpecBellWith((params) =>
      {
        return {
          ...checkout.machine.buildContext({ isOffline: params.isOffline, fetch: runFetch }),
          reportsRoutineLines: params.reportsRoutineLines,
          // A command that needs a login ends before it asks the registry without one.
          token: 'bell_cli_secret',
        };
      }, argv);
    };
  };

  return { ...checkout, runOnline: buildRun(fakeRegistry.fetch), runWithoutNetwork: buildRun(cutNetwork) };
};

const expectSuccess = (run: SpecBellRun): void =>
{
  expect(run).toMatchObject({ exitStatus: 0 });
};

describe('a project without a network after bell fetch', () =>
{
  beforeEach(() =>
  {
    serveSpecLockedApp();
    cutNetwork.mockClear();
    vi.stubGlobal('fetch', cutNetwork);
  });

  afterEach(() =>
  {
    vi.unstubAllGlobals();
  });

  it('installs, builds, checks, and formats, and sends no request', async () =>
  {
    const checkout = await createRunnableSpecCheckout();
    const lockfileText = await readFile(join(checkout.folderPath, 'rattlebell.lock'), 'utf8');

    expectSuccess(await checkout.runOnline(['fetch']));
    expectSuccess(await checkout.runWithoutNetwork(['doctor', '--project', '--no-offline']));
    expect(await readdir(checkout.folderPath)).not.toContain('.rattlebell');

    expectSuccess(await checkout.runWithoutNetwork(['install', '--offline']));
    expectSuccess(await checkout.runWithoutNetwork(['build', '--offline']));
    expectSuccess(await checkout.runWithoutNetwork(['check', '--offline']));
    expectSuccess(await checkout.runWithoutNetwork(['fmt', '--check', '--offline']));

    expect(await readFile(join(checkout.folderPath, '.rattlebell/build/app'), 'utf8')).toBe('program');
    expect(checkout.machine.proofSystem.proofRuns).toMatchObject([
      { project: { crates: [{ name: 'geometry' }, { name: 'shapes' }, { name: 'app' }] } },
    ]);
    expect(await readFile(join(checkout.folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfileText);
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('refuses to install a version the saved document refuses, before it names an absent tarball', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    serveSpecPackage('geometry', { platform: 'refused' });
    // It ends with the refusal before it downloads a tarball, and the store holds the document that says so.
    expect((await checkout.runOnline(['fetch', '--json'])).stdout).toContain('"code":"version-not-accepted"');

    const examined = await checkout.runWithoutNetwork(['doctor', '--project', '--json']);

    expect(examined.exitStatus).toBe(1);
    expect(examined.stdout).toContain('"ok":true');
    expect(examined.stdout).toContain('"code":"version-not-accepted"');

    const installed = await checkout.runWithoutNetwork(['install', '--frozen-lockfile', '--offline', '--json']);

    expect(installed.exitStatus).toBe(1);
    expect(installed.stdout).toContain('"code":"version-not-accepted"');
    expect(await readdir(checkout.folderPath)).not.toContain('.rattlebell');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('reports a package the project waives as unchecked where its document is not stored', async () =>
  {
    const checkout = await createRunnableSpecCheckout(waivingAppManifest);

    expectSuccess(await checkout.runOnline(['fetch']));
    await rm(
      join(
        checkout.machine.homeFolderPath,
        STORE_FOLDER_NAME,
        '.registry',
        encodeURIComponent(SPEC_REGISTRY_URL),
        'packages/geometry',
      ),
      { recursive: true },
    );

    const installed = await checkout.runWithoutNetwork(['install', '--frozen-lockfile', '--offline']);

    expectSuccess(installed);
    expect(installed.stdout).toContain('Could not check 1 package for a yank, an advisory, or the platform checks');
    expect(installed.stdout).toContain('does not hold the document of geometry.');
  });

  it.each(['install', 'update', 'outdated'])('names every document bell %s lacks', async (commandName) =>
  {
    const checkout = await createRunnableSpecCheckout();

    const run = await checkout.runWithoutNetwork([commandName, '--offline', '--json']);

    expect(run.stdout).toContain('"code":"not-stored"');
    expect(run.stdout).toContain('does not hold the document of geometry and the document of shapes.');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('names the list of the toolchains beside every document an install without a lockfile lacks', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    await rm(join(checkout.folderPath, 'rattlebell.lock'));

    const installed = await checkout.runWithoutNetwork(['install', '--offline', '--json']);

    expect(installed.exitStatus).toBe(1);
    expect(installed.stdout).toContain('"code":"not-stored"');
    expect(installed.stdout).toContain(
      'does not hold the list of the toolchains, the document of geometry, and the document of shapes.',
    );
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it.each([
    { title: 'bell add', argv: ['add', 'circle'] },
    { title: 'bell add --allow-young', argv: ['add', 'circle', '--allow-young'] },
    { title: 'bell add --allow-failed-proof', argv: ['add', 'circle@1.0.0', '--allow-failed-proof'] },
    { title: 'bell advisory file', argv: ['advisory', 'file', 'circle', ...advisoryOptions] },
  ])('names the document $title lacks, and leaves both project files', async (testCase) =>
  {
    const checkout = await createRunnableSpecCheckout();
    const loadTexts = (): Promise<string[]> =>
    {
      return Promise.all(
        ['rattlebell.json', 'rattlebell.lock'].map((name) => readFile(join(checkout.folderPath, name), 'utf8')),
      );
    };
    const texts = await loadTexts();

    expectSuccess(await checkout.runOnline(['fetch']));

    const added = await checkout.runWithoutNetwork([...testCase.argv, '--offline', '--json']);

    expect(added.exitStatus).toBe(1);
    expect(added.stdout).toContain('"code":"not-stored"');
    expect(added.stdout).toContain('does not hold the document of circle.');
    expect(await loadTexts()).toEqual(texts);
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it.each([
    { commandName: 'file', argv: ['geometry', ...advisoryOptions] },
    { commandName: 'change', argv: ['RATTLEBELL-2026-0001', '--severity', 'low'] },
    { commandName: 'withdraw', argv: ['RATTLEBELL-2026-0001'] },
    { commandName: 'ls', argv: ['geometry'] },
    { commandName: 'info', argv: ['RATTLEBELL-2026-0001'] },
  ])('ends bell advisory $commandName with network-required, also where the document is stored', async (testCase) =>
  {
    const checkout = await createRunnableSpecCheckout();

    expectSuccess(await checkout.runOnline(['fetch']));

    const run = await checkout.runWithoutNetwork([
      'advisory',
      testCase.commandName,
      ...testCase.argv,
      '--offline',
      '--json',
    ]);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toContain('"code":"network-required"');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('starts a project with a pin of the saved list, and without one where no list is stored', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    const unpinned = await checkout.runWithoutNetwork(['new', 'first_shape', '--offline', '--json']);

    expectSuccess(unpinned);
    expect(unpinned.stdout).toContain('"rattle":null');
    expect(unpinned.stdout).toContain('does not hold the list of the toolchains.');

    expectSuccess(await checkout.runOnline(['fetch']));

    const pinned = await checkout.runWithoutNetwork(['new', 'second_shape', '--offline', '--json']);

    expectSuccess(pinned);
    expect(pinned.stdout).toContain(`"rattle":"${SPEC_PIN}"`);
    expect(pinned.stdout).toContain('"installError":null');
    expect(await readdir(join(checkout.folderPath, 'second_shape'))).toContain('rattlebell.lock');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('names a yank the saved document holds', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    serveSpecPackage('geometry', { yank: { message: 'Loses a corner.', yankedAt: '2025-06-01T00:00:00.000Z' } });
    expectSuccess(await checkout.runOnline(['fetch']));

    const installed = await checkout.runWithoutNetwork(['install', '--offline']);

    expectSuccess(installed);
    expect(installed.stdout).toContain('Yanked, but still locked: 1 package');
    expect(installed.stdout).toContain('Loses a corner.');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('audits by the advisories the saved document holds, and says how old the answer is', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    serveSpecPackage('geometry', { advisories: [buildSpecVersionAdvisory({ fixed: null })] });
    expectSuccess(await checkout.runOnline(['fetch']));

    const audited = await checkout.runWithoutNetwork(['audit', '--offline']);

    expect(audited.exitStatus).toBe(2);
    expect(audited.stdout).toContain('Reached by a security advisory: 1 package');
    expect(audited.stderr).toContain('Offline: what the registry said comes from the store, as of ');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('names each piece an empty store lacks in one error', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    const installed = await checkout.runWithoutNetwork(['install', '--frozen-lockfile', '--offline', '--json']);

    expect(installed.exitStatus).toBe(1);
    expect(installed.stdout).toContain('"code":"not-stored"');
    expect(installed.stdout).toContain(
      'this machine does not hold the document of geometry, the document of shapes, the tarball of geometry@1.0.0, and the tarball of shapes@1.0.0.',
    );
    expect(await readdir(checkout.folderPath)).not.toContain('.rattlebell');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('names the toolchain and the proof kit where they are gone', async () =>
  {
    const checkout = await createRunnableSpecCheckout();

    expectSuccess(await checkout.runOnline(['fetch']));
    expectSuccess(await checkout.runWithoutNetwork(['install', '--offline']));
    await deleteFolderTree(join(checkout.machine.homeFolderPath, COMPILERS_FOLDER_NAME));

    const checked = await checkout.runWithoutNetwork(['check', '--offline', '--json']);

    expect(checked.stdout).toContain('"code":"not-stored"');
    expect(checked.stdout).toContain(
      `does not hold the toolchain of ${SPEC_COMPILER_TEXT} and the proof kit of ${SPEC_COMPILER_TEXT}.`,
    );
    expect(checkout.machine.proofSystem.starts).toEqual([]);
    expect(cutNetwork).not.toHaveBeenCalled();
  });
});
