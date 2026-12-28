import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecMachine } from '../testing/locked-project.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';

import { COMPILERS_FOLDER_NAME } from '../lib/compiler-store.ts';
import { deleteFolderTree } from '../lib/file-system.ts';
import { STORE_FOLDER_NAME } from '../lib/store.ts';
import { runSpecBell } from '../testing/bell-run.ts';
import { SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import {
  createSpecLockedProject,
  createSpecMachine,
  serveSpecLibrary,
  serveSpecLockedApp,
  specLockedAppManifest,
} from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { commands } from './index.ts';

const COMPILER_TEXT = 'Rattle Foundation 0.1.0-preview.3';

const cutNetwork = vi.fn<typeof fetch>(() =>
{
  throw new Error('The network is cut.');
});

// The whole of bell in the project, with the arguments as a person types them.
const runBellOn = (machine: SpecMachine, runFetch: typeof fetch, argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBell({
    argv: argv,
    commandEntries: commands,
    buildContext: (params) =>
    {
      return Promise.resolve({
        success: true,
        value: {
          ...machine.buildContext({ isOffline: params.isOffline, fetch: runFetch }),
          reportsRoutineLines: params.reportsRoutineLines,
          askPerson: params.askPerson,
          programTerminal: params.programTerminal,
        },
      });
    },
  });
};

type SpecCheckout = {
  folderPath: string;
  machine: SpecMachine;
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

const createSpecCheckout = async (manifest: ProjectManifest = specLockedAppManifest): Promise<SpecCheckout> =>
{
  const folderPath = await createSpecLockedProject(manifest);
  const machine = await createSpecMachine({ cwd: folderPath });

  return {
    folderPath: folderPath,
    machine: machine,
    runOnline: (argv) => runBellOn(machine, fakeRegistry.fetch, argv),
    runWithoutNetwork: (argv) => runBellOn(machine, cutNetwork, argv),
  };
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

  it('installs, builds, and checks, and sends no request', async () =>
  {
    const checkout = await createSpecCheckout();
    const lockfileText = await readFile(join(checkout.folderPath, 'rattlebell.lock'), 'utf8');

    expectSuccess(await checkout.runOnline(['fetch']));
    expect(await readdir(checkout.folderPath)).not.toContain('.rattlebell');

    expectSuccess(await checkout.runWithoutNetwork(['install', '--offline']));
    expectSuccess(await checkout.runWithoutNetwork(['build', '--offline']));
    expectSuccess(await checkout.runWithoutNetwork(['check', '--offline']));

    expect(await readFile(join(checkout.folderPath, '.rattlebell/build/app'), 'utf8')).toBe('program');
    expect(checkout.machine.proofSystem.proofRuns).toMatchObject([
      { project: { crates: [{ name: 'geometry' }, { name: 'shapes' }, { name: 'app' }] } },
    ]);
    expect(await readFile(join(checkout.folderPath, 'rattlebell.lock'), 'utf8')).toBe(lockfileText);
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('refuses to install a version the saved document refuses, before it names an absent tarball', async () =>
  {
    const checkout = await createSpecCheckout();

    serveSpecLibrary('geometry', { platform: 'refused' });
    // It ends with the refusal before it downloads a tarball, and the store holds the document that says so.
    expect((await checkout.runOnline(['fetch', '--json'])).stdout).toContain('"code":"version-not-accepted"');

    const installed = await checkout.runWithoutNetwork(['install', '--frozen-lockfile', '--offline', '--json']);

    expect(installed.exitStatus).toBe(1);
    expect(installed.stdout).toContain('"code":"version-not-accepted"');
    expect(await readdir(checkout.folderPath)).not.toContain('.rattlebell');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('reports a package the project waives as unchecked where its document is not stored', async () =>
  {
    const checkout = await createSpecCheckout(waivingAppManifest);

    expectSuccess(await checkout.runOnline(['fetch']));
    await rm(
      join(
        checkout.machine.homeFolderPath,
        STORE_FOLDER_NAME,
        '.registry',
        encodeURIComponent(SPEC_REGISTRY_URL),
        'packages/geometry.json',
      ),
    );

    const installed = await checkout.runWithoutNetwork(['install', '--frozen-lockfile', '--offline']);

    expectSuccess(installed);
    expect(installed.stdout).toContain('Could not check 1 package for a yank or the platform checks');
    expect(installed.stdout).toContain('does not hold the document of geometry.');
  });

  it.each(['install', 'update', 'outdated'])('names every document bell %s lacks', async (commandName) =>
  {
    const checkout = await createSpecCheckout();

    const run = await checkout.runWithoutNetwork([commandName, '--offline', '--json']);

    expect(run.stdout).toContain('"code":"not-stored"');
    // The resolution asks for them side by side, so either can come first.
    expect(run.stdout).toMatch(
      /does not hold the document of (geometry|shapes) and the document of (geometry|shapes)\./u,
    );
    expect(run.stdout).toContain('the document of geometry');
    expect(run.stdout).toContain('the document of shapes');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it.each([
    { title: 'bell add', argv: ['add', 'circle'] },
    { title: 'bell add --allow-failed-proof', argv: ['add', 'circle@1.0.0', '--allow-failed-proof'] },
  ])('names the document $title lacks, and leaves both project files', async (testCase) =>
  {
    const checkout = await createSpecCheckout();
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

  it('names a yank the saved document holds', async () =>
  {
    const checkout = await createSpecCheckout();

    serveSpecLibrary('geometry', { yank: { message: 'Loses a corner.', yankedAt: '2025-06-01T00:00:00.000Z' } });
    expectSuccess(await checkout.runOnline(['fetch']));

    const installed = await checkout.runWithoutNetwork(['install', '--offline']);

    expectSuccess(installed);
    expect(installed.stdout).toContain('Yanked, but still locked: 1 package');
    expect(installed.stdout).toContain('Loses a corner.');
    expect(cutNetwork).not.toHaveBeenCalled();
  });

  it('names each piece an empty store lacks in one error', async () =>
  {
    const checkout = await createSpecCheckout();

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
    const checkout = await createSpecCheckout();

    expectSuccess(await checkout.runOnline(['fetch']));
    expectSuccess(await checkout.runWithoutNetwork(['install', '--offline']));
    await deleteFolderTree(join(checkout.machine.homeFolderPath, COMPILERS_FOLDER_NAME));

    const checked = await checkout.runWithoutNetwork(['check', '--offline', '--json']);

    expect(checked.stdout).toContain('"code":"not-stored"');
    expect(checked.stdout).toContain(
      `does not hold the toolchain of ${COMPILER_TEXT} and the proof kit of ${COMPILER_TEXT}.`,
    );
    expect(checkout.machine.proofSystem.starts).toEqual([]);
    expect(cutNetwork).not.toHaveBeenCalled();
  });
});
