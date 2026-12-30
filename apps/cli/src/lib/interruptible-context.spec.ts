import { beforeEach, describe, expect, it } from 'vitest';

import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import { fakeRegistry } from '@rattlebell/contract/client.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { serveSpecToolchainList } from '../testing/served-answers.ts';
import { buildInterruptibleContext } from './interruptible-context.ts';

const geometryTarball = { name: toSpecName('geometry'), version: toSpecVersion('1.0.0'), isCi: false };

beforeEach(() =>
{
  fakeRegistry.reset();
  serveSpecToolchainList([specListedRelease]);
});

describe('buildInterruptibleContext', () =>
{
  it('ends a request that runs, whatever part of its answer came, and sends none after it', async () =>
  {
    const requestedPaths: (string | undefined)[] = [];
    const transferEnd = Promise.withResolvers<null>();
    const url = await startLoopbackServer((request, response) =>
    {
      requestedPaths.push(request.url);

      if (request.url?.includes('/tarballs/') !== true)
      {
        return;
      }

      response.on('close', () =>
      {
        transferEnd.resolve(null);
      });
      response.writeHead(200);
      response.write('the start of a tarball');
    });
    const machine = await createSpecMachine({ cwd: '/project' });
    const { context, interrupt } = buildInterruptibleContext({
      ...machine.buildContext({ isOffline: false, fetch: fetch }),
      registryUrl: new URL(url).origin,
    });
    const tarball = getSpecValue(await context.registry.fetchTarball(geometryTarball));
    const unansweredList = context.registry.toolchains.getToolchainList({});

    interrupt.abort();

    await expect(tarball.arrayBuffer()).rejects.toThrow('aborted');
    await expect(transferEnd.promise).resolves.toBeNull();
    expect(getSpecError(await unansweredList).code).toBe('registry-unreachable');

    const requestCount = requestedPaths.length;

    expect(getSpecError(await context.registry.fetchTarball(geometryTarball)).code).toBe('registry-unreachable');
    await expect(context.fetch(url)).rejects.toThrow('aborted');
    expect(requestedPaths).toHaveLength(requestCount);
  });

  it('keeps for a later run offline what the registry answered', async () =>
  {
    const machine = await createSpecMachine({ cwd: '/project' });
    const { context } = buildInterruptibleContext(machine.buildContext({ isOffline: false }));

    getSpecValue(await context.registry.toolchains.getToolchainList({}));

    const offlineContext = machine.buildContext({ isOffline: true });

    expect(getSpecValue(await offlineContext.registry.toolchains.getToolchainList({}))).toEqual({
      toolchains: [specListedRelease],
    });
  });

  it('leaves the context of a run offline, which sends no request, as it is', async () =>
  {
    const machine = await createSpecMachine({ cwd: '/project' });
    const offlineContext = machine.buildContext({ isOffline: true });

    expect(buildInterruptibleContext(offlineContext).context).toBe(offlineContext);
  });
});
