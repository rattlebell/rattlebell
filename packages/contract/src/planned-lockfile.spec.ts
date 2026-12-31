import { describe, expect, it, vi } from 'vitest';

import type { Feature } from './feature-support.ts';

import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { SPEC_BUILD_ARCHIVE, SPEC_COMPILER_INTEGRITY } from './listed-toolchains.fixtures.ts';
import { gitRefNameTexts, gitRepositoryUrlTexts } from './manifest.fixtures.ts';
import { packageNameSchema } from './names.ts';
import { UPDATE_FIX } from './site.ts';

// lockfile.ts as a bell has it that acts on these of the features a lockfile knows.
const loadLockfileModule = (support: Pick<Record<Feature, boolean>, 'gitDependencies' | 'capabilityLock'>) =>
{
  vi.resetModules();
  vi.doMock('./feature-support.ts', () =>
  {
    return { featureSupport: { devDependencies: false, trustBudget: false, ...support } };
  });

  return import('./lockfile.ts');
};

const bellWithoutBoth = await loadLockfileModule({ gitDependencies: false, capabilityLock: false });
const bellWithGit = await loadLockfileModule({ gitDependencies: true, capabilityLock: false });
const bellWithLock = await loadLockfileModule({ gitDependencies: false, capabilityLock: true });
const bellWithBoth = await loadLockfileModule({ gitDependencies: true, capabilityLock: true });

const INTEGRITY = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

const toolchain = {
  compiler: buildSpecFoundationCompiler(),
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: null,
};
const macToolchain = { ...toolchain, compiler: { ...toolchain.compiler, target: 'aarch64-darwin' } };

const registryPackages = {
  json: { source: 'registry', version: '1.4.0', integrity: INTEGRITY, dependencies: [] },
};
const gitPackage = {
  source: 'git',
  git: 'https://github.com/acme/strings',
  reference: { tag: 'v2.1.0' },
  commit: COMMIT,
  folder: 'crates/strings',
  version: '2.1.0',
  packRule: 1,
  integrity: INTEGRITY,
  dependencies: ['json'],
};
const capabilityRecord = {
  states: { 'any-io': 'accepted', 'contract-io': 'absent', 'foreign-code': 'unknown' },
  sources: INTEGRITY,
};

// Each as bell writes it, so what is read and written back keeps its bytes.
const plainDocument = { formatVersion: 2, packages: registryPackages, toolchain: toolchain };
const macDocument = { ...plainDocument, formatVersion: 3, macToolchain: macToolchain };
const gitDocument = { formatVersion: 4, packages: { acme__strings: gitPackage, ...registryPackages } };
const lockDocument = { formatVersion: 4, packages: registryPackages, capabilities: { json: capabilityRecord } };
const fullDocument = {
  formatVersion: 4,
  overrides: { json: '^1.0.0' },
  packages: gitDocument.packages,
  capabilities: { acme__strings: capabilityRecord, json: capabilityRecord },
  toolchain: toolchain,
  macToolchain: macToolchain,
};

const buildGitDocument = (fields: Record<string, unknown>): unknown =>
{
  return { ...gitDocument, packages: { acme__strings: { ...gitPackage, ...fields } } };
};

const buildLockDocument = (fields: Record<string, unknown>): unknown =>
{
  return { ...lockDocument, capabilities: { json: { ...capabilityRecord, ...fields } } };
};

describe('buildLockfileDocument', () =>
{
  it.each([
    { bell: 'without either form', module: bellWithoutBoth, documents: { plainDocument, macDocument } },
    { bell: 'with git sources', module: bellWithGit, documents: { plainDocument, macDocument, gitDocument } },
    { bell: 'with the capability lock', module: bellWithLock, documents: { plainDocument, macDocument, lockDocument } },
    {
      bell: 'with both',
      module: bellWithBoth,
      documents: { plainDocument, macDocument, gitDocument, lockDocument, fullDocument },
    },
  ])('gives back each lockfile a bell $bell reads, byte for byte', ({ module, documents }) =>
  {
    for (const document of Object.values(documents))
    {
      const lockfile = module.lockfileFormat2Schema.parse(document);

      expect(JSON.stringify(module.buildLockfileDocument(lockfile))).toBe(JSON.stringify(document));
    }
  });

  it('keeps the mark of a project that locks capabilities and has accepted none', () =>
  {
    const document = { formatVersion: 4, packages: {}, capabilities: {} };
    const lockfile = bellWithBoth.lockfileFormat2Schema.parse(document);

    expect(bellWithBoth.buildLockfileDocument(lockfile)).toEqual(document);
  });

  it.each([
    { document: { ...plainDocument, formatVersion: 4 }, expected: plainDocument },
    { document: { ...macDocument, formatVersion: 4 }, expected: macDocument },
  ])('goes back to the format $expected.formatVersion once nothing needs a newer one', ({ document, expected }) =>
  {
    const lockfile = bellWithBoth.lockfileFormat2Schema.parse(document);

    expect(bellWithBoth.buildLockfileDocument(lockfile)).toEqual(expected);
  });

  it('writes the keys, the names, and the dependencies in one order, whatever the order it was given', () =>
  {
    const shuffledDocument = {
      macToolchain: macToolchain,
      capabilities: {
        json: capabilityRecord,
        acme__strings: Object.fromEntries(Object.entries(capabilityRecord).toReversed()),
      },
      packages: {
        ...registryPackages,
        acme__strings: Object.fromEntries(Object.entries(gitPackage).toReversed()),
      },
      toolchain: toolchain,
      overrides: fullDocument.overrides,
      formatVersion: 4,
    };
    const lockfile = bellWithBoth.lockfileFormat2Schema.parse(shuffledDocument);

    expect(JSON.stringify(bellWithBoth.buildLockfileDocument(lockfile))).toBe(JSON.stringify(fullDocument));
  });
});

describe('lockfileFormat2Schema with every planned form', () =>
{
  it('answers null for the capabilities of a project that does not lock them', () =>
  {
    expect(bellWithBoth.lockfileFormat2Schema.parse(plainDocument)).toHaveProperty('capabilities', null);
    expect(bellWithBoth.lockfileFormat2Schema.parse(gitDocument)).toHaveProperty('capabilities', null);
  });

  it.each([
    { case: 'a branch', document: buildGitDocument({ reference: { branch: 'main' } }) },
    { case: 'the commit itself', document: buildGitDocument({ reference: undefined }) },
    { case: 'a package at the root of its repository', document: buildGitDocument({ folder: undefined }) },
  ])('takes a git package locked by $case', ({ document }) =>
  {
    expect(bellWithBoth.lockfileFormat2Schema.safeParse(document).success).toBe(true);
  });

  it.each([
    { case: 'git sources in format 2', document: { ...gitDocument, formatVersion: 2 } },
    { case: 'capabilities in format 2', document: { ...lockDocument, formatVersion: 2 } },
    { case: 'capabilities in format 3', document: { ...macDocument, capabilities: {} } },
    {
      case: 'format 4 with a toolchain for a Mac alone',
      document: { formatVersion: 4, packages: {}, macToolchain: macToolchain },
    },
    { case: 'a short commit', document: buildGitDocument({ commit: COMMIT.slice(0, 7) }) },
    { case: 'a git package without its commit', document: buildGitDocument({ commit: undefined }) },
    { case: 'a git package without its integrity', document: buildGitDocument({ integrity: undefined }) },
    { case: 'a git package without its pack rule', document: buildGitDocument({ packRule: undefined }) },
    { case: 'the pack rule 0', document: buildGitDocument({ packRule: 0 }) },
    { case: 'a folder outside the repository', document: buildGitDocument({ folder: '../strings' }) },
    { case: 'a tag beside a branch', document: buildGitDocument({ reference: { tag: 'v2.1.0', branch: 'main' } }) },
    { case: 'a git package with a key it does not know', document: buildGitDocument({ depth: 1 }) },
    { case: 'a record without its sources', document: buildLockDocument({ sources: undefined }) },
    {
      case: 'a record that leaves out a capability',
      document: buildLockDocument({ states: { 'any-io': 'absent', 'contract-io': 'absent' } }),
    },
    {
      case: 'a capability it does not know',
      document: buildLockDocument({ states: { ...capabilityRecord.states, network: 'absent' } }),
    },
    {
      case: 'a state it does not know',
      document: buildLockDocument({ states: { ...capabilityRecord.states, 'any-io': 'refused' } }),
    },
  ])('refuses $case', ({ document }) =>
  {
    expect(bellWithBoth.lockfileFormat2Schema.safeParse(document).success).toBe(false);
  });

  it.each(gitRepositoryUrlTexts.refused)('refuses a git package from %j', (url) =>
  {
    expect(bellWithBoth.lockfileFormat2Schema.safeParse(buildGitDocument({ git: url })).success).toBe(false);
  });

  it.each(gitRefNameTexts.refused)('refuses a git package of the tag %j', (tag) =>
  {
    const document = buildGitDocument({ reference: { tag: tag } });

    expect(bellWithBoth.lockfileFormat2Schema.safeParse(document).success).toBe(false);
  });
});

describe('findLockfileFormatError', () =>
{
  const filePath = 'demo/rattlebell.lock';

  it.each([
    { bell: 'without either form', module: bellWithoutBoth, newerFormat: 4, formatsText: '2 and 3' },
    { bell: 'with git sources', module: bellWithGit, newerFormat: 5, formatsText: '2, 3, and 4' },
    { bell: 'with the capability lock', module: bellWithLock, newerFormat: 5, formatsText: '2, 3, and 4' },
    { bell: 'with both', module: bellWithBoth, newerFormat: 5, formatsText: '2, 3, and 4' },
  ])('names the formats a bell $bell reads', ({ module, newerFormat, formatsText }) =>
  {
    const json = { formatVersion: newerFormat, packages: {} };

    expect(module.findLockfileFormatError({ json: json, filePath: filePath })).toEqual({
      code: 'invalid-lockfile',
      message:
        `demo/rattlebell.lock has the format ${newerFormat}, written by a newer bell than this one, which reads the formats ${formatsText}.`,
      fix: UPDATE_FIX,
    });
  });

  it.each([
    {
      bell: 'with git sources alone',
      module: bellWithGit,
      document: fullDocument,
      keyText: '"capabilities"',
    },
    {
      bell: 'with the capability lock alone',
      module: bellWithLock,
      document: fullDocument,
      keyText: '"git" in "packages"',
    },
  ])('names the form of format 4 a bell $bell does not act on', ({ module, document, keyText }) =>
  {
    expect(module.lockfileFormat2Schema.safeParse(document).success).toBe(false);
    expect(module.findLockfileFormatError({ json: document, filePath: filePath })).toEqual({
      code: 'invalid-lockfile',
      message: `demo/rattlebell.lock holds ${keyText}, which this version of bell does not support yet.`,
      fix: UPDATE_FIX,
    });
  });

  it('leaves a lockfile of format 4 to the schema once bell acts on both forms', () =>
  {
    expect(bellWithBoth.findLockfileFormatError({ json: fullDocument, filePath: filePath })).toBeNull();
  });
});

describe('findLockedRegistryPackage', () =>
{
  it('finds none for a git package', () =>
  {
    const lockfile = bellWithBoth.lockfileFormat2Schema.parse(gitDocument);

    expect(bellWithBoth.findLockedRegistryPackage(lockfile, packageNameSchema.parse('acme__strings'))).toBeNull();
  });
});
