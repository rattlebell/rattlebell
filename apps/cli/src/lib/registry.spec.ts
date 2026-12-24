import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildRegistryClient } from './registry.ts';

describe('buildRegistryClient', () =>
{
  it('ends the transfer of a refused tarball, so a body that never ends holds no command', async () =>
  {
    const transferEnd = Promise.withResolvers<null>();
    const url = await startLoopbackServer((_, response) =>
    {
      response.on('close', () =>
      {
        transferEnd.resolve(null);
      });
      response.writeHead(404);
      response.write('the start of a body');
    });
    const client = buildRegistryClient({ registryUrl: new URL(url).origin, fetch: fetch }, null);

    const refused = await client.fetchTarball({
      name: packageNameSchema.parse('json'),
      version: versionSchema.parse('1.2.3'),
    });

    expect(refused.success ? null : refused.error.code).toBe('not-found');
    await expect(transferEnd.promise).resolves.toBeNull();
  });
});
