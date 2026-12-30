import type { PackageAtVersion } from '@rattlebell/contract/names';

import { beforeEach, describe, expect, it } from 'vitest';

import { fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';

import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { buildSpecContractsDocument, buildSpecContractsRoute, serveSpecContracts } from '../testing/contracts.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { createServedContractsReader } from './served-contracts.ts';

const versions = Array.from({ length: 12 }, (_, index): PackageAtVersion =>
{
  return { name: toSpecName('json'), version: toSpecVersion(`1.${index}.0`) };
});

describe('createServedContractsReader', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();

    for (const version of versions)
    {
      serveSpecContracts(version, buildSpecContractsDocument(version));
    }
  });

  it('asks for each version once, at most eight at a time, and keeps the answers', async () =>
  {
    let runningCount = 0;
    let mostRunningCount = 0;
    const { context } = buildFakeRegistrySpecContext({});
    const { packages } = context.registry;
    const reader = createServedContractsReader({
      ...context,
      registry: {
        ...context.registry,
        packages: {
          ...packages,
          getContractsDocument: async (request) =>
          {
            runningCount += 1;
            mostRunningCount = Math.max(mostRunningCount, runningCount);

            const answer = await packages.getContractsDocument(request);

            runningCount -= 1;

            return answer;
          },
        },
      },
    });

    await reader.loadAhead(versions);
    await reader.loadAhead(versions);

    for (const version of versions)
    {
      expect(await reader.load(version)).toMatchObject({
        success: true,
        value: { kind: 'served', contracts: { origin: 'registry', document: version } },
      });
    }

    expect(mostRunningCount).toBe(8);
    expect(fakeRegistry.requests).toHaveLength(versions.length);
  });

  it('counts only the versions nobody asked for before, each once, and reports nothing where none is left', async () =>
  {
    const { context, reportedEvents } = buildFakeRegistrySpecContext({});
    const reader = createServedContractsReader(context);
    const [first, second, third] = versions;

    if (first === undefined || second === undefined || third === undefined)
    {
      throw new Error('The spec lists versions.');
    }

    await reader.load(first);
    await reader.loadAhead([first, second, third, second]);
    await reader.loadAhead([first, second, third]);

    expect(reportedEvents).toEqual([0, 1, 2].map((done) =>
    {
      return {
        kind: 'activity',
        label: 'Asking the registry for contracts',
        progress: { done: done, total: 2 },
      };
    }));
  });

  it('keeps a failure too, so no later round asks a registry that is down again', async () =>
  {
    const [version] = versions;

    if (version === undefined)
    {
      throw new Error('The spec lists versions.');
    }

    fakeRegistry.answerRoute(buildSpecContractsRoute(version.name, version.version), [UNREACHABLE_ANSWER]);

    const reader = createServedContractsReader(buildFakeRegistrySpecContext({}).context);
    await reader.loadAhead([version]);
    const requestCount = fakeRegistry.requests.length;

    expect(await reader.load(version)).toMatchObject({ success: false, error: { code: 'registry-unreachable' } });
    expect(fakeRegistry.requests).toHaveLength(requestCount);
  });

  it('asks nobody and reports nothing offline', async () =>
  {
    const { context, reportedEvents } = buildFakeRegistrySpecContext({});
    const reader = createServedContractsReader({ ...context, offline: specOfflineRun });

    await reader.loadAhead(versions);

    for (const version of versions)
    {
      expect(await reader.load(version)).toEqual({
        success: true,
        value: { kind: 'not-served', cause: 'offline' },
      });
    }

    expect(fakeRegistry.requests).toEqual([]);
    expect(reportedEvents).toEqual([]);
  });
});
