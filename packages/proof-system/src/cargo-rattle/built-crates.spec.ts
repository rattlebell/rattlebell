import type { BuiltCrate, ProofProject } from '../proof-system.ts';
import type { TakeOrders } from './built-crates.ts';

import { crateNameSchema } from '@rattlebell/contract/names';
import { integritySchema, sizedIntegritySchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildTakeOrders, findBuiltFolderFault, findNamedCrateFault, listBuiltFileNames } from './built-crates.ts';
import { buildSpecBuiltCrate, specProject, specProjectWithInternalCrates } from './spec-project.fixtures.ts';
import { toolPathSchema } from './tool-places.ts';
import { buildProofToolProject } from './tool-project.ts';

const baseFileNames = [
  'acme__base.rti',
  'acme__base.rtc',
  'acme__base.contracts',
  'acme__base.contracts.below',
  'acme__base.contracts.layouts',
  'acme__base.typing',
];

describe('listBuiltFileNames', () =>
{
  it('names the files a proof takes of a crate', () =>
  {
    expect(listBuiltFileNames(crateNameSchema.parse('acme__base'))).toEqual(baseFileNames);
  });
});

describe('findNamedCrateFault', () =>
{
  // The root acme__top depends on acme__base, and each has internal crates.
  const toolProject = buildProofToolProject(specProjectWithInternalCrates);

  it('finds none for the main crate and an internal crate of a dependency, both in the version of its package', () =>
  {
    const builtCrates = [buildSpecBuiltCrate('acme__base'), buildSpecBuiltCrate('acme__base___table')];

    expect(findNamedCrateFault(toolProject, builtCrates)).toBeNull();
  });

  it.each([
    {
      title: 'a crate the project does not hold',
      builtCrates: [buildSpecBuiltCrate('acme__other')],
      fault: 'the project has no crate acme__other, which was handed over as built',
    },
    {
      title: 'the crate of the package under proof',
      builtCrates: [buildSpecBuiltCrate('acme__top')],
      fault: 'the crate acme__top was handed over as built, and it is of the package the proof is for',
    },
    {
      title: 'an internal crate of the package under proof',
      builtCrates: [buildSpecBuiltCrate('acme__top___codec')],
      fault: 'the crate acme__top___codec was handed over as built, and it is of the package the proof is for',
    },
    {
      title: 'a crate in another version, behind one without a fault',
      builtCrates: [buildSpecBuiltCrate('acme__base'), buildSpecBuiltCrate('acme__base___table', '1.0.1')],
      fault: 'the crate acme__base___table was handed over as built in the version 1.0.1, and the project has 1.0.0',
    },
    {
      title: 'a crate named twice',
      builtCrates: [buildSpecBuiltCrate('acme__base'), buildSpecBuiltCrate('acme__base')],
      fault: 'the crate acme__base was handed over as built twice',
    },
  ])('names $title', ({ builtCrates, fault }) =>
  {
    expect(findNamedCrateFault(toolProject, builtCrates)).toBe(fault);
  });
});

describe('findBuiltFolderFault', () =>
{
  type FolderEntry = Parameters<typeof findBuiltFolderFault>[1][number];

  const builtCrate = buildSpecBuiltCrate('acme__base');
  const { 'acme__base.typing': typingFile, ...otherFiles } = builtCrate.files;

  // Of the packed files.
  const buildEntries = (fileNames: string[], isFile = true): FolderEntry[] =>
  {
    return fileNames.map((fileName) => ({ name: `${fileName}.zst`, isFile: () => isFile }));
  };

  it('finds none where each packed file a proof takes is a regular one with its integrity', () =>
  {
    expect(findBuiltFolderFault(builtCrate, buildEntries(baseFileNames))).toBeNull();
  });

  it.each<{ title: string; files?: BuiltCrate['files']; entries?: FolderEntry[]; fault: string; }>([
    {
      title: 'an integrity left out',
      files: otherFiles,
      fault: 'the built crate acme__base came without the integrity of acme__base.typing',
    },
    {
      title: 'a file the folder lacks',
      entries: buildEntries(baseFileNames.slice(1)),
      fault: 'the built crate acme__base lacks the file acme__base.rti.zst',
    },
    {
      title: 'an integrity of a file no proof takes',
      files: { ...builtCrate.files, 'acme__base.bodies': sizedIntegritySchema.parse(typingFile) },
      fault: 'the built crate acme__base came with acme__base.bodies, which is no file a proof takes',
    },
    {
      title: 'a file of the folder no proof takes',
      entries: buildEntries([...baseFileNames, 'acme__other.rti']),
      fault: 'the built crate acme__base came with acme__other.rti.zst, which is no file a proof takes',
    },
    {
      title: 'an unpacked file beside its packed one',
      entries: [...buildEntries(baseFileNames), { name: 'acme__base.rti', isFile: () => true }],
      fault: 'the built crate acme__base came with acme__base.rti, which is no file a proof takes',
    },
    {
      title: 'an entry that is no regular file',
      entries: [...buildEntries(baseFileNames.slice(0, -1)), ...buildEntries(baseFileNames.slice(-1), false)],
      fault: 'the built crate acme__base has acme__base.typing.zst, which is no regular file',
    },
  ])('names $title', ({ files, entries, fault }) =>
  {
    const givenCrate = { ...builtCrate, files: files ?? builtCrate.files };

    expect(findBuiltFolderFault(givenCrate, entries ?? buildEntries(baseFileNames))).toBe(fault);
  });
});

describe('buildTakeOrders', () =>
{
  const buildSpecOrders = (project: ProofProject, builtCrates: BuiltCrate[]): TakeOrders =>
  {
    return buildTakeOrders({
      toolProject: buildProofToolProject(project),
      toolPath: toolPathSchema.parse('/in/toolchain/cargo_rattle.py'),
      builtCratesFolderPath: toolPathSchema.parse('/in/work/built'),
      builtCrates: builtCrates,
    });
  };

  const buildAssumingCrate = (name: string, functionNames: string[], isComplete = true): BuiltCrate =>
  {
    return { ...buildSpecBuiltCrate(name), assumed: { functionNames: functionNames, isComplete: isComplete } };
  };

  const listOrderedFunctionNames = (orders: TakeOrders): Record<string, string[]> =>
  {
    return Object.fromEntries(Object.entries(orders.crates).map(([name, order]) => [name, order.foreignFunctionNames]));
  };

  it('names the tool and the folder by their paths, and each file by its SHA-256 in hex', () =>
  {
    const builtCrate: BuiltCrate = {
      ...buildSpecBuiltCrate('acme__base'),
      files: {
        'acme__base.rti': {
          integrity: integritySchema.parse('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='),
          sizeBytes: 0,
        },
      },
    };

    expect(buildSpecOrders(specProjectWithInternalCrates, [builtCrate, {
      ...builtCrate,
      name: crateNameSchema.parse('acme__base___table'),
      files: {},
    }])).toEqual({
      tool: {
        path: '/in/toolchain/cargo_rattle.py',
        sha256: '73835178f037fc770c660836255be2e845b24304e836b56ac6be06e7fb483285',
      },
      builtCratesFolderPath: '/in/work/built',
      crates: {
        acme__base: {
          files: { 'acme__base.rti': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
          foreignFunctionNames: [],
          isForeignListWhole: true,
        },
        acme__base___table: { files: {}, foreignFunctionNames: [], isForeignListWhole: true },
      },
    });
  });

  // The project has table of acme__base, and not extra, which no package above it reaches.
  const baseFunctionNames = [
    'acme__base::getppid',
    'acme__base___table::getuid',
    'std::exit',
    'acme__base::signals::kill',
    'acme__base___extra::geteuid',
    'serve::getgid',
    'program::getegid',
  ];

  it('gives each crate its own functions, the main one those of the library too, and none of a crate the project lacks', () =>
  {
    const orders = buildSpecOrders(specProjectWithInternalCrates, [
      buildAssumingCrate('acme__base___table', baseFunctionNames),
      buildAssumingCrate('acme__base', baseFunctionNames),
    ]);

    expect(listOrderedFunctionNames(orders)).toEqual({
      acme__base___table: ['acme__base___table::getuid'],
      acme__base: ['acme__base::getppid', 'std::exit', 'acme__base::signals::kill'],
    });
  });

  it('gives an internal crate the functions of the library where the proof makes the main one', () =>
  {
    const orders = buildSpecOrders(specProjectWithInternalCrates, [
      buildAssumingCrate('acme__base___table', baseFunctionNames),
    ]);

    expect(listOrderedFunctionNames(orders)).toEqual({
      acme__base___table: ['acme__base___table::getuid', 'std::exit'],
    });
  });

  it('leaves a function of another package to the crate of that one, whether the proof takes or makes it', () =>
  {
    const middleCrate = buildAssumingCrate('acme__middle', ['acme__base::getppid', 'acme__middle::getuid']);

    expect(listOrderedFunctionNames(buildSpecOrders(specProject, [middleCrate]))).toEqual({
      acme__middle: ['acme__middle::getuid'],
    });
    expect(listOrderedFunctionNames(buildSpecOrders(specProject, [
      buildAssumingCrate('acme__base', ['acme__base::getppid']),
      middleCrate,
    ]))).toEqual({
      acme__base: ['acme__base::getppid'],
      acme__middle: ['acme__middle::getuid'],
    });
  });

  it('says that the list of a crate is not whole where that of its package is not, and of no other one', () =>
  {
    const { crates } = buildSpecOrders(specProject, [
      buildAssumingCrate('acme__base', ['acme__base::getppid'], false),
      buildAssumingCrate('acme__middle', []),
    ]);

    expect(crates).toMatchObject({
      acme__base: { foreignFunctionNames: ['acme__base::getppid'], isForeignListWhole: false },
      acme__middle: { foreignFunctionNames: [], isForeignListWhole: true },
    });
  });
});
