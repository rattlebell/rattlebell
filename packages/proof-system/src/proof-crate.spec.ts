import type { PackageRules } from './package/rules.ts';
import type { ProofCrate } from './proof-system.ts';

import { describe, expect, it } from 'vitest';

import { checkedRules, projectRules } from './package/rules.ts';
import { buildSpecManifest } from './project-manifest.fixtures.ts';
import { buildSpecInternalCrate, buildSpecProgram } from './proof-crate.fixtures.ts';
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
        buildSpecInternalCrate(BITS),
        buildSpecInternalCrate(WIRE, [BITS]),
        buildSpecInternalCrate(CODEC, [WIRE]),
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

  it('reads the braces of a module of the name of a clause as code', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': '',
      'crates/codec/src/lib.rt': '',
      'crates/wire/src/lib.rt': `pub mod spec {\n    // Used by ${CODEC}.\n}\n`,
    });

    expect((await loadSpecCrate(folderPath)).internalCrates.found).toEqual([
      buildSpecInternalCrate(CODEC),
      buildSpecInternalCrate(WIRE),
    ]);
  });

  it.each([
    {
      title: 'the block of a condition with a pattern in braces',
      text: `fn send() {
    if let Frame { size } = next() && !canceled {
        put('"', ${CODEC}::f())
    }
}
`,
    },
    {
      title: 'the body behind a clause that follows a trailing comma',
      text: `fn send<T>()
where
    T: Copy,
    total_if {
        ⊤ -- the "size
    }
{ ${CODEC}::f() }
`,
    },
  ])('reads a use in $title', async ({ text }) =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': '',
      'crates/codec/src/lib.rt': '',
      'crates/wire/src/lib.rt': text,
    });

    expect((await loadSpecCrate(folderPath)).internalCrates.found).toEqual([
      buildSpecInternalCrate(CODEC),
      buildSpecInternalCrate(WIRE, [CODEC]),
    ]);
  });

  it('takes a name of AnTT that starts with the name of a crate for no use', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': '',
      'crates/codec/src/lib.rt': `use ${WIRE};\n`,
      'crates/wire/src/lib.rt': '',
      'crates/wire/proofs/Lib.antt': `${CODEC}-total : Nat\n${CODEC}-total = 0\n`,
    });

    expect((await loadSpecCrate(folderPath)).internalCrates).toEqual({
      found: [buildSpecInternalCrate(WIRE), buildSpecInternalCrate(CODEC, [WIRE])],
      faults: [],
    });
  });

  it('reads an identifier of ten million characters', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': `use a___${'a_'.repeat(5_000_000)}a;\nuse ${CODEC};\n`,
      'crates/codec/src/lib.rt': '',
    });

    expect((await loadSpecCrate(folderPath)).usedCrateNames).toEqual([CODEC]);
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
    expect((await loadSpecCrate(folderPath, checkedRules)).internalCrates.faults).toEqual([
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
      found: [buildSpecProgram('dump', [CODEC, WIRE]), buildSpecProgram('serve')],
      faults: [
        '"bins/watch.rt" belongs to no program, since each one is a folder, such as bins/serve with src/main.rt',
      ],
    });
  });
});
