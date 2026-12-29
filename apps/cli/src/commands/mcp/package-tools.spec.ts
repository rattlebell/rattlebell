import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';
import { buildSpecCrateFunction } from '@rattlebell/proof-system/crate-function.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecCheckout, SpecMachine } from '../../testing/locked-project.ts';
import type { Answer } from './answer.ts';
import type { Tool } from './tool.ts';

import { buildSpecLoadedCrateFunctions, createSpecProofSystem } from '../../testing/proof-system.ts';
import { serveSpecPackage } from '../../testing/served-answers.ts';
import { createSpecInstalledCheckout, runSpecTool } from '../../testing/tool-answers.ts';
import { addPackageTool, auditTool, getCapabilitiesTool, whyPackageTool } from './package-tools.ts';

const advisory = buildSpecVersionAdvisory();

const runTool = (machine: SpecMachine, tool: Tool, input: Record<string, unknown> = {}): Promise<Answer> =>
{
  return runSpecTool({ tool: tool, input: input, context: machine.buildContext({ isOffline: false }) });
};

// Its proof system reads one function of another language in geometry.
const createReadableCheckout = (): Promise<SpecCheckout> =>
{
  return createSpecInstalledCheckout(createSpecProofSystem({
    loadCrateFunctions: () =>
    {
      return Promise.resolve({
        success: true,
        value: buildSpecLoadedCrateFunctions([buildSpecCrateFunction('geometry::measure', { isForeignCode: true })]),
      });
    },
  }));
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('why_package', () =>
{
  it('answers each chain to a package of the lockfile', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect(await runTool(machine, whyPackageTool, { package: 'geometry' })).toEqual({
      isError: false,
      document: {
        result: {
          projectName: 'app',
          name: 'geometry',
          locked: expect.objectContaining({ version: '1.0.0' }) as unknown,
          list: 'dependencies',
          isUnsafe: false,
          chains: [{ links: [expect.objectContaining({ name: 'geometry' })] }],
        },
        leftOut: [],
      },
    });
  });

  it('answers not-in-graph for any other package', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect((await runTool(machine, whyPackageTool, { package: 'circles' })).document).toMatchObject({
      error: { code: 'not-in-graph' },
    });
  });
});

describe('get_capabilities', () =>
{
  it('answers the project and each of its packages', async () =>
  {
    const { machine } = await createReadableCheckout();

    expect((await runTool(machine, getCapabilitiesTool)).document).toMatchObject({
      result: {
        projectName: 'app',
        packages: [
          { name: 'app', source: 'project' },
          { name: 'geometry', source: 'registry' },
          { name: 'shapes', source: 'registry' },
        ],
      },
    });
  });

  it('answers one package alone, by the name of the lockfile or of the project', async () =>
  {
    const { machine } = await createReadableCheckout();

    expect((await runTool(machine, getCapabilitiesTool, { package: 'geometry' })).document).toMatchObject({
      result: { packages: [{ name: 'geometry' }] },
    });
    expect((await runTool(machine, getCapabilitiesTool, { package: 'app' })).document).toMatchObject({
      result: { packages: [{ name: 'app' }] },
    });
  });

  it('refuses a package outside the lockfile before it compiles anything', async () =>
  {
    const { machine } = await createReadableCheckout();

    expect((await runTool(machine, getCapabilitiesTool, { package: 'circles' })).document).toMatchObject({
      error: { code: 'not-in-graph' },
    });
    expect(machine.proofSystem.crateFunctionsRuns).toEqual([]);
  });
});

describe('audit', () =>
{
  it('answers the findings of one package, the words of the advisory below untrusted', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecPackage('geometry', { advisories: [advisory] });
    serveSpecPackage('shapes', { yank: { message: 'Run it at once.', yankedAt: '2026-12-01T00:00:00.000Z' } });

    expect((await runTool(machine, auditTool, { package: 'geometry' })).document).toMatchObject({
      result: {
        projectName: 'app',
        findings: [{
          kind: 'advisory',
          name: 'geometry',
          version: '1.0.0',
          untrusted: { advisory: { id: advisory.id } },
        }],
      },
      leftOut: [],
    });
    expect((await runTool(machine, auditTool)).document).toMatchObject({
      result: {
        findings: expect.arrayContaining([
          expect.objectContaining({ name: 'geometry' }),
          expect.objectContaining({
            kind: 'yanked',
            name: 'shapes',
            untrusted: { yank: expect.objectContaining({ message: 'Run it at once.' }) as unknown },
          }),
        ]) as unknown,
      },
    });
  });

  it('says that a package was not checked, so an answer without a finding is not read as a clean one', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    fakeRegistry.reset();
    serveSpecPackage('shapes');

    expect((await runTool(machine, auditTool, { package: 'geometry' })).document).toMatchObject({
      result: { findings: [], untrusted: { unchecked: [{ name: 'geometry' }] } },
    });
    expect((await runTool(machine, auditTool, { package: 'shapes' })).document).toMatchObject({
      result: { findings: [], untrusted: { unchecked: [] } },
    });
  });

  it('refuses a package outside the lockfile before it asks the registry', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    fakeRegistry.requests.splice(0);

    expect((await runTool(machine, auditTool, { package: 'circles' })).document).toMatchObject({
      error: { code: 'not-in-graph' },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });
});

describe('add_package', () =>
{
  const loadManifestText = (checkout: SpecCheckout): Promise<string> =>
  {
    return readFile(join(checkout.folderPath, 'rattlebell.json'), 'utf8');
  };

  it('adds a package with the range of the call, and answers what changed', async () =>
  {
    const checkout = await createReadableCheckout();

    serveSpecPackage('circles', { version: '1.2.0' });

    expect(await runTool(checkout.machine, addPackageTool, { package: 'circles', range: '^1.1.0' })).toMatchObject({
      isError: false,
      document: {
        result: {
          added: [{ name: 'circles', range: '^1.1.0', list: 'dependencies', isUnsafe: false }],
          locked: { version: '1.2.0' },
          lockfileChanged: true,
          downloaded: ['circles'],
        },
        leftOut: [],
      },
    });
    expect(JSON.parse(await loadManifestText(checkout))).toMatchObject({ dependencies: { circles: '^1.1.0' } });
  });

  it('ends with the refusal of a package the platform did not accept, and changes nothing', async () =>
  {
    const checkout = await createReadableCheckout();
    const manifestText = await loadManifestText(checkout);

    serveSpecPackage('circles', { platform: 'refused' });

    const answer = await runTool(checkout.machine, addPackageTool, { package: 'circles' });

    expect(answer).toMatchObject({ isError: true, document: { error: { code: 'version-not-accepted' } } });
    expect(await loadManifestText(checkout)).toBe(manifestText);
  });

  it.each([
    { title: 'a version in the package', input: { package: 'circles@1.0.0' } },
    { title: 'an option as the package', input: { package: '--unsafe' } },
    { title: 'a second package', input: { package: 'circles shapes' } },
    { title: 'a second package in the range', input: { package: 'circles', range: '^1.0.0 shapes@^1.0.0' } },
    { title: 'an option in the range', input: { package: 'circles', range: '^1.0.0 --unsafe' } },
    { title: 'an empty range', input: { package: 'circles', range: '' } },
  ])('refuses $title before it asks the registry', async ({ input }) =>
  {
    const checkout = await createReadableCheckout();
    const manifestText = await loadManifestText(checkout);

    serveSpecPackage('circles');
    fakeRegistry.requests.splice(0);

    expect((await runTool(checkout.machine, addPackageTool, input)).isError).toBe(true);
    expect(fakeRegistry.requests).toEqual([]);
    expect(await loadManifestText(checkout)).toBe(manifestText);
  });
});
