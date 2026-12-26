import { describe, expect, it } from 'vitest';

import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { SPEC_BUILD_ARCHIVE, SPEC_COMPILER_INTEGRITY, SPEC_PROOF_KIT_ARCHIVE } from './listed-toolchains.fixtures.ts';
import { findLockfileFormatError, lockfileFormat2Schema, lockfileSchema } from './lockfile.ts';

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

const LOCKED_COMPILER_TOOLCHAIN = {
  compiler: buildSpecFoundationCompiler(),
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
};

const LOCKFILE_OF_FORMAT_2 = { formatVersion: 2, toolchain: LOCKED_COMPILER_TOOLCHAIN, packages: LOCKFILE.packages };

describe('lockfileFormat2Schema', () =>
{
  it.each([
    { case: 'with its toolchain', lockfile: LOCKFILE_OF_FORMAT_2 },
    { case: 'without a pin', lockfile: { formatVersion: 2, packages: LOCKFILE.packages } },
    {
      case: 'with a toolchain without a kit, and with overrides',
      lockfile: {
        formatVersion: 2,
        toolchain: { ...LOCKED_COMPILER_TOOLCHAIN, proofKitIntegrity: null },
        overrides: { acme__strings: '^2.0.0' },
        packages: LOCKFILE.packages,
      },
    },
  ])('reads a lockfile $case and adds no key, so writing it back keeps its bytes', (testCase) =>
  {
    const lockfile = lockfileFormat2Schema.parse(testCase.lockfile);

    expect(JSON.stringify(lockfile)).toBe(JSON.stringify(testCase.lockfile));
  });

  it.each([
    { case: 'the format of an older bell', lockfile: LOCKFILE },
    { case: 'a toolchain of an older bell', lockfile: { ...LOCKFILE_OF_FORMAT_2, toolchain: LOCKED_TOOLCHAIN } },
    { case: 'a toolchain of null', lockfile: { ...LOCKFILE_OF_FORMAT_2, toolchain: null } },
    {
      case: 'a toolchain that leaves out the hash of its kit',
      lockfile: { ...LOCKFILE_OF_FORMAT_2, toolchain: { ...LOCKED_COMPILER_TOOLCHAIN, proofKitIntegrity: undefined } },
    },
    {
      case: 'a toolchain with a key it does not know',
      lockfile: { ...LOCKFILE_OF_FORMAT_2, toolchain: { ...LOCKED_COMPILER_TOOLCHAIN, sizeBytes: 1 } },
    },
    {
      case: 'a compiler with a key it does not know',
      lockfile: {
        ...LOCKFILE_OF_FORMAT_2,
        toolchain: {
          ...LOCKED_COMPILER_TOOLCHAIN,
          compiler: { ...LOCKED_COMPILER_TOOLCHAIN.compiler, channel: 'preview' },
        },
      },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(lockfileFormat2Schema.safeParse(testCase.lockfile).success).toBe(false);
  });
});

describe('findLockfileFormatError', () =>
{
  const filePath = 'demo/rattlebell.lock';

  it('says how to replace a lockfile of the format of an older bell', () =>
  {
    expect(findLockfileFormatError({ json: LOCKFILE, filePath: filePath })).toEqual({
      code: 'invalid-lockfile',
      message: 'demo/rattlebell.lock has the format 1, which bell wrote before version 0.9.0 and no longer reads.',
      fix:
        'Delete demo/rattlebell.lock and run `bell install --no-frozen-lockfile` outside CI, then commit the new rattlebell.lock.',
    });
  });

  it('says to update bell for the format of a newer one, whatever else the lockfile holds', () =>
  {
    expect(findLockfileFormatError({ json: { formatVersion: 3, crates: [] }, filePath: filePath })).toEqual({
      code: 'invalid-lockfile',
      message:
        'demo/rattlebell.lock has the format 3, written by a newer bell than this one, which reads the format 2.',
      fix: 'Update the CLI as https://rattlebell.com/docs/install-the-cli#update shows, and run the command again.',
    });
  });

  it.each([LOCKFILE_OF_FORMAT_2, { formatVersion: 2 }, { packages: {} }, { formatVersion: 'two' }, null, 'text'])(
    'leaves %j to the schema',
    (json) =>
    {
      expect(findLockfileFormatError({ json: json, filePath: filePath })).toBeNull();
    },
  );
});

describe('lockfileSchema', () =>
{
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
    { case: 'with an integrity of another digest', toolchain: { ...LOCKED_TOOLCHAIN, integrity: 'sha512-AAAA' } },
    { case: 'with a key it does not know', toolchain: { ...LOCKED_TOOLCHAIN, sizeBytes: 1 } },
  ])('refuses a toolchain $case', (testCase) =>
  {
    expect(lockfileSchema.safeParse({ ...LOCKFILE, toolchain: testCase.toolchain }).success).toBe(false);
  });
});
