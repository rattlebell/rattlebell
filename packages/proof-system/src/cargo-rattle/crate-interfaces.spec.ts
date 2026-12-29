import { describe, expect, it } from 'vitest';

import { buildSpecCrate } from '../proof-crate.fixtures.ts';
import { listCrateInterfaces } from './crate-interfaces.ts';
import { toolPathSchema } from './tool-places.ts';

describe('listCrateInterfaces', () =>
{
  it.each([
    {
      kind: 'library' as const,
      interfacePaths: [
        '/toolchain/std/core.rti',
        '/toolchain/std/alloc.rti',
        '/toolchain/std/std.rti',
        '/work/target/check/acme__base.rti',
      ],
    },
    {
      kind: 'program' as const,
      interfacePaths: ['/toolchain/std/core.rti', '/toolchain/std/std.rti', '/work/target/check/acme__base.rti'],
    },
  ])('names what a $kind sees of the library, then each crate it depends on', (testCase) =>
  {
    const interfaces = listCrateInterfaces({
      toolchainFolderPath: toolPathSchema.parse('/toolchain'),
      targetFolderPath: toolPathSchema.parse('/work/target'),
      crate: buildSpecCrate('acme__top', { kind: testCase.kind, dependencyNames: ['acme__base'] }),
    });

    expect(interfaces.map((crateInterface) => crateInterface.interfacePath)).toEqual(testCase.interfacePaths);
    expect(interfaces.at(-1)?.codegenInterfacePath).toBe('/work/target/check/acme__base.rtc');
  });
});
