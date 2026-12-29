import { describe, expect, it } from 'vitest';

import { DEAD_PID } from '../testing/dead-process.ts';
import { buildOwnerHash, isEntryAbandoned } from './entry-owner.ts';

const uuid = '01234567-89AB-CDEF-8123-456789ABCDEF';
const registry = `+-o Mac  <class IOPlatformExpertDevice>
  {
    "IOPlatformUUID" = "${uuid}"
  }`;

describe('buildOwnerHash', () =>
{
  it('recognises the dead process on the same Mac after a change of network', async () =>
  {
    const before = buildOwnerHash('mac.local', '', registry);
    const after = buildOwnerHash('mac.fritz.box', '', registry.replace(uuid, uuid.toLowerCase()));

    expect(before).toMatch(/^[a-f0-9]{12}$/u);
    expect(after).toBe(before);
    expect(
      await isEntryAbandoned({
        entryPath: import.meta.filename,
        entryOwner: { ownerHash: before, pid: DEAD_PID, startMs: 1 },
        currentOwner: { ownerHash: after, pid: process.pid, startMs: Math.round(performance.timeOrigin) },
      }),
    ).toBe(true);
  });

  it('distinguishes Macs of the same name and processes in separate pid namespaces', () =>
  {
    const first = buildOwnerHash('mac.local', '', registry);

    expect(buildOwnerHash('mac.local', '', registry.replace(uuid, `1${uuid.slice(1)}`))).not.toBe(first);
    expect(buildOwnerHash('mac.local', 'pid:[1]', registry)).not.toBe(first);
  });

  it.each([
    '',
    'unrelated',
    '"IOPlatformUUID" = "unknown"',
    '"IOPlatformUUID" = "00000000-0000-0000-0000-000000000000"',
    '"IOPlatformUUID" = "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF"',
  ])(
    'keeps the host name when ioreg gives no usable id in %j',
    (output) =>
    {
      expect(buildOwnerHash('mac.local', '', output)).toBe(buildOwnerHash('mac.local', ''));
    },
  );
});
