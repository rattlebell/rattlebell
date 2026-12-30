import type { PackageRules } from './package/rules.ts';
import type { ProofCrateSource } from './proof-crate.ts';
import type { PackagePrograms, ProofCrate } from './proof-system.ts';

import { rm } from 'node:fs/promises';

import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { describe, expect, it, vi } from 'vitest';

import { loadProgramFolders } from './package/programs.ts';
import { checkedRules, dependencyRules, projectRules } from './package/rules.ts';
import { buildSpecCrate, buildSpecInternalCrate, buildSpecProgram } from './proof-crate.fixtures.ts';
import { loadProofCrate, loadProofPrograms, loadProofProject } from './proof-crate.ts';
import { createSpecPackage, createSpecPackageWithTexts } from './spec-package.fixtures.ts';

vi.mock('./package/programs.ts', { spy: true });

const loadSpecCrate = (folderPath: string, rules: PackageRules = projectRules): Promise<ProofCrate> =>
{
  return loadProofCrate({
    manifest: buildSpecProjectManifest('acme__http', { version: '1.2.0', dependencies: { acme__base: '^1.0.0' } }),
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

  it('reads the words of a clause in a .rs file as ordinary names', async () =>
  {
    const folderPath = await createSpecPackageWithTexts({
      'src/lib.rt': '',
      'crates/bits/src/lib.rs': `fn list(requires: Names) {
    for name in requires {
        // As ${WIRE}.
    }
}
`,
      'crates/codec/src/lib.rt': '',
      'crates/wire/src/lib.rs': `fn send(ensures: bool) {
    if ensures {
        put('"', ${CODEC}::f())
    }
}
`,
    });

    expect((await loadSpecCrate(folderPath)).internalCrates.found).toMatchObject([
      { name: BITS, usedCrateNames: [] },
      { name: CODEC, usedCrateNames: [] },
      { name: WIRE, usedCrateNames: [CODEC] },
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

  it.each([
    { kind: 'library' as const, rootFilePath: 'src/lib.rt', mostBeside: 32 },
    { kind: 'program' as const, rootFilePath: 'src/main.rt', mostBeside: 31 },
  ])('takes $mostBeside programs beside $rootFilePath, and none of more', async ({ mostBeside, ...rootFields }) =>
  {
    const loadPrograms = async (count: number): Promise<PackagePrograms> =>
    {
      const programPaths = Array.from({ length: count }, (_, i) => `bins/tool_${i}/src/main.rt`);
      const folderPath = await createSpecPackage([rootFields.rootFilePath, 'bins/watch.rt', ...programPaths]);

      return loadProofPrograms(buildSpecCrate('acme__http', { ...rootFields, folderPath: folderPath }), projectRules);
    };
    const folderFault = expect.stringContaining('"bins/watch.rt" belongs to no program') as unknown;
    const most = await loadPrograms(mostBeside);

    expect(most.found).toHaveLength(mostBeside);
    expect(most.faults).toEqual([folderFault]);
    expect(await loadPrograms(mostBeside + 1)).toEqual({
      found: [],
      faults: [folderFault, 'the package has 33 programs, and at most 32 are allowed'],
    });
  });

  it.each([
    {
      title: 'a program beside a root program of its name is a fault',
      rootFields: { kind: 'program' as const, rootFilePath: 'src/main.rt' },
      faults: ['src/main.rt and bins/http are both the program http, and each needs a name of its own'],
    },
    {
      title: 'a program beside a library of its name is none',
      rootFields: { kind: 'library' as const, rootFilePath: 'src/lib.rt' },
      faults: [],
    },
  ])('says that $title', async ({ rootFields, faults }) =>
  {
    const folderPath = await createSpecPackage([rootFields.rootFilePath, 'bins/http/src/main.rt']);
    const crate = buildSpecCrate('acme__http', { ...rootFields, folderPath: folderPath });

    expect(await loadProofPrograms(crate, projectRules)).toEqual({ found: [buildSpecProgram('http')], faults: faults });
  });
});

const createSpecSource = async (params: {
  name: string;
  dependencyNames?: string[];
  rules?: PackageRules;
  texts?: Record<string, string>;
}): Promise<ProofCrateSource> =>
{
  return {
    manifest: buildSpecProjectManifest(params.name, {
      dependencies: Object.fromEntries((params.dependencyNames ?? []).map((name) => [name, '^1.0.0'])),
    }),
    folderPath: await createSpecPackageWithTexts({ 'src/lib.rt': '', ...params.texts }),
    rules: params.rules ?? projectRules,
  };
};

describe('loadProofProject', () =>
{
  it('orders each package after its dependencies, with its internal crates, and takes the programs of the root alone', async () =>
  {
    const base = await createSpecSource({
      name: 'acme__base',
      texts: { 'crates/bits/src/lib.rt': '', 'bins/draw/src/main.rt': '' },
    });
    const json = await createSpecSource({ name: 'acme__json', dependencyNames: ['acme__base'] });
    const http = await createSpecSource({
      name: 'acme__http',
      dependencyNames: ['acme__json'],
      texts: { 'crates/codec/src/lib.rt': '', 'bins/serve/src/main.rt': `use ${CODEC};\n` },
    });

    expect(await loadProofProject({ root: http, dependencies: [json, base] })).toEqual({
      kind: 'built',
      project: {
        crates: [
          buildSpecCrate('acme__base', {
            folderPath: base.folderPath,
            internalCrates: { found: [buildSpecInternalCrate('acme__base___bits')], faults: [] },
          }),
          buildSpecCrate('acme__json', { folderPath: json.folderPath, dependencyNames: ['acme__base'] }),
          buildSpecCrate('acme__http', {
            folderPath: http.folderPath,
            dependencyNames: ['acme__json'],
            internalCrates: { found: [buildSpecInternalCrate(CODEC)], faults: [] },
          }),
        ],
        programs: { found: [buildSpecProgram('serve', [CODEC])], faults: [] },
      },
    });
  });

  it('holds each package, and the programs of the root, to the rules of its source', async () =>
  {
    const folderName = 'c'.repeat(60);
    const texts = { [`crates/${folderName}/src/lib.rt`]: '', 'bins/serve/rattlebell.json': '{}' };
    const base = await createSpecSource({ name: 'acme__base', rules: dependencyRules, texts: texts });
    const buildRoot = (rules: PackageRules): Promise<ProofCrateSource> =>
    {
      return createSpecSource({ name: 'acme__http', dependencyNames: ['acme__base'], rules: rules, texts: texts });
    };

    expect(await loadProofProject({ root: await buildRoot(projectRules), dependencies: [base] })).toMatchObject({
      project: {
        crates: [
          { internalCrates: { found: [{ name: `acme__base___${folderName}` }], faults: [] } },
          { internalCrates: { found: [], faults: [expect.stringContaining('at most 64 are allowed')] } },
        ],
        programs: { found: [], faults: [] },
      },
    });
    expect(await loadProofProject({ root: await buildRoot(checkedRules), dependencies: [base] })).toMatchObject({
      project: { programs: { found: [], faults: [expect.stringContaining('"bins/serve" holds a rattlebell.json')] } },
    });
  });

  it.each([
    {
      title: 'a dependency without its package',
      rootDependencyNames: ['acme__base'],
      baseDependencyNames: ['acme__gone'],
      fault: { kind: 'package-missing', name: 'acme__gone', dependentName: 'acme__base' },
    },
    {
      title: 'a cycle',
      rootDependencyNames: ['acme__base'],
      baseDependencyNames: ['acme__http'],
      fault: { kind: 'cycle', names: ['acme__http', 'acme__base', 'acme__http'] },
    },
    {
      title: 'a package nothing depends on',
      rootDependencyNames: [],
      baseDependencyNames: [],
      fault: { kind: 'package-unreached', name: 'acme__base' },
    },
  ])('passes on $title', async (testCase) =>
  {
    const result = await loadProofProject({
      root: await createSpecSource({ name: 'acme__http', dependencyNames: testCase.rootDependencyNames }),
      dependencies: [await createSpecSource({ name: 'acme__base', dependencyNames: testCase.baseDependencyNames })],
    });

    expect(result).toEqual(testCase.fault);
  });

  it('names the first package whose internal crates the system does not let it read, the dependencies first', async () =>
  {
    const root = await createSpecSource({ name: 'acme__http', dependencyNames: ['acme__base'] });
    const base = await createSpecSource({ name: 'acme__base' });

    await rm(root.folderPath, { recursive: true });

    expect(await loadProofProject({ root: root, dependencies: [base] })).toEqual({
      kind: 'unread',
      source: root,
      part: 'internal-crates',
      code: 'ENOENT',
    });

    await rm(base.folderPath, { recursive: true });

    expect(await loadProofProject({ root: root, dependencies: [base] })).toEqual({
      kind: 'unread',
      source: base,
      part: 'internal-crates',
      code: 'ENOENT',
    });
  });

  it('names the root whose programs the system does not let it read', async () =>
  {
    const root = await createSpecSource({ name: 'acme__http' });

    vi.mocked(loadProgramFolders).mockRejectedValueOnce(
      Object.assign(new Error('The disk failed.'), { code: 'EIO' }),
    );

    expect(await loadProofProject({ root: root, dependencies: [] })).toEqual({
      kind: 'unread',
      source: root,
      part: 'programs',
      code: 'EIO',
    });
  });

  it('throws an error without a code of the system, which is a bug', async () =>
  {
    const root = await createSpecSource({ name: 'acme__http' });

    vi.mocked(loadProgramFolders).mockRejectedValueOnce(new Error('A bug.'));

    await expect(loadProofProject({ root: root, dependencies: [] })).rejects.toThrow('A bug.');
  });
});
