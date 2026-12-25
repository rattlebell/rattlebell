import { describe, expect, it } from 'vitest';

import { lockfileSchema } from './lockfile.ts';
import { TESTED_TOOLCHAIN_FIXTURE } from './toolchains.fixtures.ts';

const LOCKFILE = {
  formatVersion: 1,
  packages: {
    acme__strings: {
      source: 'registry',
      version: '2.1.0',
      integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
      dependencies: [],
    },
  },
};

const LOCKED_TOOLCHAIN = {
  rattle: '0123456789abcdef0123456789abcdef01234567',
  target: 'x86_64-linux',
  integrity: 'sha256-LCa0a2j/xo/5m0U8HTBBNBNCLXBkg7+g+YpeiGJm564=',
};

const LOCKED_TESTED_TOOLCHAIN = {
  rattle: TESTED_TOOLCHAIN_FIXTURE.rattle,
  target: TESTED_TOOLCHAIN_FIXTURE.target,
  integrity: TESTED_TOOLCHAIN_FIXTURE.integrity,
  port: TESTED_TOOLCHAIN_FIXTURE.port,
};

describe('lockfileSchema', () =>
{
  it('reads a tested toolchain beside the verified one', () =>
  {
    const lockfile = { ...LOCKFILE, toolchain: LOCKED_TOOLCHAIN, testedToolchain: LOCKED_TESTED_TOOLCHAIN };

    expect(lockfileSchema.parse(lockfile)).toEqual(lockfile);
  });

  it.each([
    { case: 'without its port', toolchain: LOCKED_TOOLCHAIN },
    { case: 'of the verified target', toolchain: { ...LOCKED_TESTED_TOOLCHAIN, target: 'x86_64-linux' } },
    {
      case: 'with a key of its port it does not know',
      toolchain: { ...LOCKED_TESTED_TOOLCHAIN, port: { ...LOCKED_TESTED_TOOLCHAIN.port, name: 'port' } },
    },
  ])('refuses a tested toolchain $case', (testCase) =>
  {
    expect(lockfileSchema.safeParse({ ...LOCKFILE, testedToolchain: testCase.toolchain }).success).toBe(false);
  });

  it('reads a lockfile without a toolchain and adds no key, so writing it back keeps its bytes', () =>
  {
    const lockfile = lockfileSchema.parse(LOCKFILE);

    expect(JSON.stringify(lockfile)).toBe(JSON.stringify(LOCKFILE));
  });

  it('reads the toolchain the project pins', () =>
  {
    expect(lockfileSchema.parse({ ...LOCKFILE, toolchain: LOCKED_TOOLCHAIN }).toolchain).toEqual(LOCKED_TOOLCHAIN);
  });

  it('reads the overrides the packages were resolved under, and refuses an override that is no range', () =>
  {
    expect(lockfileSchema.parse({ ...LOCKFILE, overrides: { acme__strings: '^2.0.0' } }).overrides).toEqual({
      acme__strings: '^2.0.0',
    });
    expect(lockfileSchema.safeParse({ ...LOCKFILE, overrides: { acme__strings: { path: '../strings' } } }).success)
      .toBe(false);
  });

  it.each([
    { case: 'null', toolchain: null },
    { case: 'without its integrity', toolchain: { rattle: LOCKED_TOOLCHAIN.rattle, target: LOCKED_TOOLCHAIN.target } },
    { case: 'with an abbreviated commit', toolchain: { ...LOCKED_TOOLCHAIN, rattle: '0123456' } },
    { case: 'with another target', toolchain: { ...LOCKED_TOOLCHAIN, target: 'aarch64-linux' } },
    { case: 'with the target of a port', toolchain: { ...LOCKED_TOOLCHAIN, target: 'aarch64-darwin' } },
    { case: 'with an integrity of another digest', toolchain: { ...LOCKED_TOOLCHAIN, integrity: 'sha512-AAAA' } },
    { case: 'with a key it does not know', toolchain: { ...LOCKED_TOOLCHAIN, sizeBytes: 1 } },
  ])('refuses a toolchain $case', (testCase) =>
  {
    expect(lockfileSchema.safeParse({ ...LOCKFILE, toolchain: testCase.toolchain }).success).toBe(false);
  });
});
