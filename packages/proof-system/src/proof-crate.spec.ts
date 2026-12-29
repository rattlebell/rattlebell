import type { PackageRules } from './package/rules.ts';
import type { ProofCrate } from './proof-system.ts';

import { describe, expect, it } from 'vitest';

import { packedRules, projectRules } from './package/rules.ts';
import { buildSpecManifest } from './project-manifest.fixtures.ts';
import { loadProofCrate, loadProofPrograms } from './proof-crate.ts';
import { createSpecPackage, createSpecPackageWithTexts } from './spec-package.fixtures.ts';

const loadSpecCrate = (folderPath: string, rules: PackageRules = projectRules): Promise<ProofCrate> =>
{
  return loadProofCrate({
    manifest: buildSpecManifest('acme__http', { version: '1.2.0', dependencies: { acme__base: '^1.0.0' } }),
    folderPath: folderPath,
    rules: rules,
  });
};

const CODEC = 'acme__http___codec';
const WIRE = 'acme__http___wire';
const BITS = 'acme__http___bits';

describe('loadProofCrate', () =>
{
  it('takes a package without internal crates from its manifest', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({ 'src/lib.rt': `use ${CODEC};\n` });

    expect(await loadSpecCrate(folderPath)).toEqual({
      name: 'acme__http',
      version: '1.2.0',
      kind: 'library',
      folderPath: folderPath,
      rootFilePath: 'src/lib.rt',
      dependencyNames: ['acme__base'],
      usedCrateNames: [],
      internalCrates: { found: [], faults: [] },
      unprovedModules: [],
      axioms: [],
    });
  });

  it('reads what each crate uses from its sources in both languages, and orders the internal crates by it', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': `use ${CODEC} as codec;\n`,
      'src/deep/part.rt': `fn part() { ${WIRE}::send() }\n`,
      'src/table.txt': `${BITS}\n`,
      'crates/codec/src/lib.rt': `use ${WIRE}::Frame;\n`,
      'crates/wire/src/lib.rt': 'pub struct Frame;\n',
      'crates/wire/lemmas/Frame.antt': `import Rattle.${BITS}.Shift\nimport Rattle.${WIRE}.Frame\n`,
      'crates/bits/src/lib.rt': `// Used by ${CODEC}.\npub fn shift() { print("${CODEC}") }\n`,
    });
    const crate = await loadSpecCrate(folderPath);

    expect(crate.usedCrateNames).toEqual([CODEC, WIRE]);
    expect(crate.internalCrates).toEqual({
      found: [
        { name: BITS, folderPath: 'crates/bits', rootFilePath: 'src/lib.rt', usedCrateNames: [] },
        { name: WIRE, folderPath: 'crates/wire', rootFilePath: 'src/lib.rt', usedCrateNames: [BITS] },
        { name: CODEC, folderPath: 'crates/codec', rootFilePath: 'src/lib.rt', usedCrateNames: [WIRE] },
      ],
      faults: [],
    });
  });

  // The compiler refuses the source, at the place where it names the crate.
  it('leaves out a name without its folder, one whose folder is broken, and one of another package', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': `use ${CODEC};\nuse ${WIRE};\nuse ${BITS};\nuse acme__base___codec;\n`,
      'crates/codec/src/lib.rt': '',
      'crates/wire/lib.rt': '',
    });
    const crate = await loadSpecCrate(folderPath);

    expect(crate.usedCrateNames).toEqual([CODEC]);
    expect(crate.internalCrates.faults).toEqual([
      'the folder "crates/wire" holds no regular file at src/lib.rt or src/lib.rs, so it is no internal crate',
    ]);
  });

  it('reads no file that belongs to no crate', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': '',
      'src/main.rt': `use ${CODEC};\n`,
      'proofs/.Draft.antt': `import Rattle.${CODEC}\n`,
      'build.rt': `use ${CODEC};\n`,
      'crates/codec/src/lib.rt': '',
    });

    expect((await loadSpecCrate(folderPath)).usedCrateNames).toEqual([]);
  });

  it('names each step of a circle by its file and its line', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': `use ${CODEC};\n`,
      'crates/bits/src/lib.rt': '',
      'crates/codec/src/lib.rt': `use ${BITS};\n\nuse ${WIRE};\n`,
      'crates/wire/src/lib.rt': 'mod back;\n',
      'crates/wire/src/back.rt': `\nuse ${CODEC};\n`,
    });
    const crate = await loadSpecCrate(folderPath);

    expect(crate.usedCrateNames).toEqual([]);
    expect(crate.internalCrates).toEqual({
      found: [],
      faults: [
        `the internal crates use each other in a circle: "crates/codec/src/lib.rt" uses ${WIRE} at line 3, "crates/wire/src/back.rt" uses ${CODEC} at line 2`,
      ],
    });
  });

  it('holds the package to the rules it is given', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      ...Array.from({ length: 33 }, (_, i) => `crates/part${i}/src/lib.rt`),
    ]);

    expect((await loadSpecCrate(folderPath)).internalCrates.faults).toEqual([]);
    expect((await loadSpecCrate(folderPath, packedRules)).internalCrates.faults).toEqual([
      'the package has 33 internal crates, and at most 32 are allowed',
    ]);
  });
});

describe('loadProofPrograms', () =>
{
  it('reads which internal crates each program uses', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': '',
      'bins/dump/src/main.rt': `use ${WIRE};\nuse ${CODEC};\n`,
      'bins/serve/src/main.rt': 'use acme__http;\n',
      'bins/watch.rt': '',
      'crates/codec/src/lib.rt': '',
      'crates/wire/src/lib.rt': '',
    });

    expect(await loadProofPrograms(await loadSpecCrate(folderPath), projectRules)).toEqual({
      found: [
        { name: 'dump', folderPath: 'bins/dump', rootFilePath: 'src/main.rt', usedCrateNames: [CODEC, WIRE] },
        { name: 'serve', folderPath: 'bins/serve', rootFilePath: 'src/main.rt', usedCrateNames: [] },
      ],
      faults: [
        '"bins/watch.rt" belongs to no program, since each one is a folder, such as bins/serve with src/main.rt',
      ],
    });
  });
});
