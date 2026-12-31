import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecCheckout } from '../../testing/locked-project.ts';

import { createSpecInstalledCheckout } from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { serveSpecPackage, serveSpecReleases, serveSpecVersions } from '../../testing/served-answers.ts';
import { loadSpecMeasuringFunction, runSpecTool } from '../../testing/tool-answers.ts';
import { addPackageTool, auditTool, getCapabilitiesTool, whyPackageTool } from './package-tools.ts';

const advisory = buildSpecVersionAdvisory();

const createReadableCheckout = (): Promise<SpecCheckout> =>
{
  return createSpecInstalledCheckout(createSpecProofSystem({ loadCrateFunctions: loadSpecMeasuringFunction }));
};

// An affected version and the one that closes its advisory, a day old by the clock of the spec.
const serveSpecYoungFix = (name: string, affectedVersion: string, fixedVersion: string): void =>
{
  const releases = [affectedVersion, fixedVersion].map((version) =>
  {
    return { version: version, files: { 'src/lib.rt': 'pub fn read() {}\n' } };
  });

  serveSpecVersions(
    serveSpecReleases(name, releases).map((served) =>
    {
      return served.version === fixedVersion
        ? { ...served, publishedAt: '2025-12-31T00:00:00.000Z' }
        : { ...served, advisories: [advisory] };
    }),
  );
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
    const answer = await runSpecTool({ machine: machine, tool: whyPackageTool, input: { package: 'geometry' } });

    expect(answer).toEqual({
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

  it('also offers the single shortest chain without a registry request', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const before = fakeRegistry.requests.length;
    const answer = await runSpecTool({
      machine: machine,
      tool: whyPackageTool,
      input: { package: 'geometry', shortest: true },
    });

    expect(answer.document).toMatchObject({
      result: { shortestOnly: true, chains: [{ links: [{ name: 'geometry' }] }] },
    });
    expect(fakeRegistry.requests).toHaveLength(before);
  });

  it('limits the number of chains separately from answer pagination', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const before = fakeRegistry.requests.length;
    const answer = await runSpecTool({
      machine: machine,
      tool: whyPackageTool,
      input: { package: 'geometry', limit: 1 },
    });

    expect(answer.document).toMatchObject({
      result: { limit: 1, hasMore: false, chains: [{ links: [{ name: 'geometry' }] }] },
    });
    expect(fakeRegistry.requests).toHaveLength(before);
  });

  it('answers not-in-graph for any other package', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const answer = await runSpecTool({ machine: machine, tool: whyPackageTool, input: { package: 'circles' } });

    expect(answer.document).toMatchObject({
      error: { code: 'not-in-graph' },
    });
  });
});

describe('get_capabilities', () =>
{
  it('answers the project and each of its packages', async () =>
  {
    const { machine } = await createReadableCheckout();

    expect((await runSpecTool({ machine: machine, tool: getCapabilitiesTool })).document).toMatchObject({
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

  it.each(['geometry', 'app'])('answers %s alone, a package of the lockfile or the project', async (name) =>
  {
    const { machine } = await createReadableCheckout();
    const answer = await runSpecTool({ machine: machine, tool: getCapabilitiesTool, input: { package: name } });

    expect(answer.document).toMatchObject({ result: { packages: [{ name: name }] } });
  });

  it('refuses a package outside the lockfile before it compiles anything', async () =>
  {
    const { machine } = await createReadableCheckout();
    const answer = await runSpecTool({ machine: machine, tool: getCapabilitiesTool, input: { package: 'circles' } });

    expect(answer.document).toMatchObject({
      error: { code: 'not-in-graph' },
    });
    expect(machine.proofSystem.crateFunctionsRuns).toEqual([]);
  });
});

describe('audit', () =>
{
  it('answers the findings of one package, or of all for the project, each word of a publisher below untrusted', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecPackage('geometry', { advisories: [advisory] });
    serveSpecPackage('shapes', { yank: { message: 'Run it at once.', yankedAt: '2026-12-01T00:00:00.000Z' } });

    const answer = await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'geometry' } });

    expect(answer.document).toMatchObject({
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

    const wholeAnswer = await runSpecTool({ machine: machine, tool: auditTool });

    expect(await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'app' } })).toEqual(wholeAnswer);
    expect(wholeAnswer.document).toMatchObject({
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

  it('names the locked versions that skip the minimum release age below untrusted, of one package or of all', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecYoungFix('geometry', '0.9.0', '1.0.0');

    const youngFixes = [{ name: 'geometry', version: '1.0.0', closedAdvisories: [{ message: advisory.message }] }];
    const wholeAnswer = await runSpecTool({ machine: machine, tool: auditTool });
    const geometryAnswer = await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'geometry' } });
    const shapesAnswer = await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'shapes' } });

    expect(wholeAnswer.document).toMatchObject({ result: { untrusted: { youngFixes: youngFixes } } });
    expect(geometryAnswer.document).toMatchObject({ result: { untrusted: { youngFixes: youngFixes } } });
    expect(shapesAnswer.document).toMatchObject({ result: { untrusted: { youngFixes: [] } } });
  });

  it('says that a package was not checked, so an answer without a finding is not read as a clean one', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    fakeRegistry.reset();
    serveSpecPackage('shapes');

    const uncheckedAnswer = await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'geometry' } });
    const cleanAnswer = await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'shapes' } });

    expect(uncheckedAnswer.document).toMatchObject({
      result: { findings: [], untrusted: { unchecked: [{ name: 'geometry' }] } },
    });
    expect(cleanAnswer.document).toMatchObject({
      result: { findings: [], untrusted: { unchecked: [] } },
    });
  });

  it('refuses a package outside the lockfile before it asks the registry', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const answer = await runSpecTool({ machine: machine, tool: auditTool, input: { package: 'circles' } });

    expect(answer.document).toMatchObject({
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

    const answer = await runSpecTool({
      machine: checkout.machine,
      tool: addPackageTool,
      input: { package: 'circles', range: '^1.1.0' },
    });

    expect(answer).toMatchObject({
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

  it('names what skips the minimum release age, and what waits for it, below untrusted', async () =>
  {
    const checkout = await createReadableCheckout();

    serveSpecYoungFix('circles', '1.0.0', '1.1.0');

    const answer = await runSpecTool({
      machine: checkout.machine,
      tool: addPackageTool,
      input: { package: 'circles', range: '^1.0.0' },
    });

    expect(answer.document).toMatchObject({
      result: {
        locked: { version: '1.1.0' },
        untrusted: {
          youngFixes: [{ name: 'circles', version: '1.1.0', closedAdvisories: [{ message: advisory.message }] }],
          waitingFixes: [],
        },
      },
    });
  });

  it('ends with the refusal of a package the platform did not accept, and changes nothing', async () =>
  {
    const checkout = await createReadableCheckout();
    const manifestText = await loadManifestText(checkout);

    serveSpecPackage('circles', { platform: 'refused' });

    const answer = await runSpecTool({
      machine: checkout.machine,
      tool: addPackageTool,
      input: { package: 'circles' },
    });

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

    const answer = await runSpecTool({ machine: checkout.machine, tool: addPackageTool, input: input });

    expect(answer.isError).toBe(true);
    expect(fakeRegistry.requests).toEqual([]);
    expect(await loadManifestText(checkout)).toBe(manifestText);
  });
});
