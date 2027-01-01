import type { ToolCrate, ToolProject } from './tool-project.ts';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { packageNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { noPackagePrograms } from '../package/programs.ts';
import { buildSpecCrate, buildSpecInternalCrate, buildSpecProgram } from '../proof-crate.fixtures.ts';
import { isCrateSourcePath } from '../source-folders.ts';
import {
  specProgramProject,
  specProgramProjectWithInternalCrates,
  specProject,
  specProjectWithInternalCrates,
  specProjectWithPrograms,
} from './spec-project.fixtures.ts';
import {
  buildProofToolProject,
  buildTestToolProject,
  buildToolProject,
  correctProvingLine,
  findAnsweringPackageName,
  findAnsweringPackageNameOfFile,
  findSourcePlace,
  getDeclaringCrateName,
  isProofSourcePath,
  listPackagePrograms,
  listProjectErrors,
  listRootSourceCrates,
  listSourceCrates,
  listUnlinkedLibraryNames,
  listUnsupportedSettings,
} from './tool-project.ts';

const baseName = packageNameSchema.parse('acme__base');

const listGeneratedProgramNames = (toolProject: ToolProject): string[] =>
{
  return toolProject.crates.filter((crate) => crate.kind === 'generated-program').map((crate) => crate.name);
};

const listProgramCrates = (toolProject: ToolProject): ToolCrate[] =>
{
  return toolProject.crates.filter((crate) => crate.kind !== 'library');
};

// What each crate of the one manifest depends on.
const readDependencyNames = (toolProject: ToolProject): Record<string, string[]> =>
{
  const manifest = rattleManifestSchema.parse(parseJsonText(toolProject.generatedFiles[0]?.text ?? ''));

  return Object.fromEntries(Object.entries(manifest.crates).map(([name, crate]) => [name, crate.deps]));
};

describe('buildToolProject', () =>
{
  it.each([
    { title: 'a library', project: specProject, crateNames: ['acme__base', 'acme__middle', 'acme__top'] },
    {
      title: 'a program',
      project: specProgramProject,
      crateNames: ['acme__base', 'acme__middle', 'acme__top', 'acme__app'],
    },
  ])('names the crates of $title alone in one manifest', (testCase) =>
  {
    const toolProject = buildToolProject(testCase.project);
    const [manifestFile, ...otherFiles] = toolProject.generatedFiles;

    expect(listGeneratedProgramNames(toolProject)).toEqual([]);
    expect(otherFiles).toEqual([]);
    expect(manifestFile?.relativePath).toBe('Rattle.json');

    const manifest = rattleManifestSchema.parse(parseJsonText(manifestFile?.text ?? ''));

    expect(Object.keys(manifest.crates)).toEqual(testCase.crateNames);
  });

  it('takes every internal crate of the root, and of a dependency those its main crate reaches', () =>
  {
    const toolProject = buildToolProject(specProjectWithInternalCrates);

    expect(readDependencyNames(toolProject)).toEqual({
      acme__base___table: ['std'],
      acme__base: ['std', 'acme__base___table'],
      acme__top___codec: ['std', 'acme__base'],
      acme__top: ['std', 'acme__base', 'acme__top___codec'],
      acme__top___frame: ['std', 'acme__base', 'acme__top___codec', 'acme__top'],
      acme__top___spare: ['std', 'acme__base', 'acme__top'],
      serve: ['std', 'acme__base', 'acme__top___frame', 'acme__top'],
      program: ['std', 'acme__base', 'acme__top___frame', 'acme__top'],
    });
    expect(listUnlinkedLibraryNames(toolProject)).toEqual(['acme__top___spare']);
  });

  it('takes the internal crates of a root that is a program, on which none of them can depend', () =>
  {
    const toolProject = buildToolProject(specProgramProjectWithInternalCrates);

    expect(readDependencyNames(toolProject)).toEqual({
      acme__app___codec: ['std'],
      acme__app: ['std', 'acme__app___codec'],
      acme__app___spare: ['std'],
    });
  });

  it('throws for a project without a crate, which only a caller at fault hands in', () =>
  {
    expect(() =>
    {
      return buildToolProject({ crates: [], programs: noPackagePrograms });
    }).toThrow('A project holds no crate.');
  });
});

describe('buildProofToolProject', () =>
{
  it('names each crate of a library in one manifest, with a program above the root', () =>
  {
    const toolProject = buildProofToolProject(specProject);

    expect(listGeneratedProgramNames(toolProject)).toEqual(['proof_root']);
    expect(listPackagePrograms(toolProject)).toEqual([]);
    expect(toolProject.generatedFiles).toEqual([
      {
        relativePath: 'Rattle.json',
        text: `{
  "name": "acme__top",
  "version": "1.0.0",
  "crates": {
    "acme__base": {
      "path": "acme__base",
      "deps": [
        "std"
      ]
    },
    "acme__middle": {
      "path": "acme__middle",
      "deps": [
        "std",
        "acme__base"
      ]
    },
    "acme__top": {
      "path": "acme__top",
      "deps": [
        "std",
        "acme__middle"
      ]
    },
    "proof_root": {
      "path": "proof_root",
      "deps": [
        "std",
        "acme__top"
      ]
    }
  }
}
`,
      },
      { relativePath: 'proof_root/src/main.rt', text: 'fn main() {}\n' },
    ]);
  });

  it('puts no program above a root that is one', () =>
  {
    const toolProject = buildProofToolProject(specProgramProject);

    expect(listGeneratedProgramNames(toolProject)).toEqual([]);
    expect(listPackagePrograms(toolProject)).toMatchObject([
      { role: { kind: 'main' }, name: 'acme__app', programName: 'app' },
    ]);
    expect(toolProject.generatedFiles).toEqual(buildToolProject(specProgramProject).generatedFiles);
  });

  it('puts no program above a library that has programs beside it, each a crate that uses the library', () =>
  {
    const toolProject = buildProofToolProject(specProjectWithPrograms);

    expect(listGeneratedProgramNames(toolProject)).toEqual([]);
    expect(listPackagePrograms(toolProject)).toMatchObject([
      { name: 'serve', programName: 'serve' },
      { name: 'program', programName: '2048' },
    ]);
    expect(toolProject.crates.find((crate) => crate.name === 'program')).toEqual({
      kind: 'program',
      role: { kind: 'below-bins' },
      name: 'program',
      package: toolProject.rootPackage,
      rootFilePath: 'src/main.rt',
      dependencyNames: ['acme__middle', 'acme__top'],
      toolFolderPath: 'program',
      sourceFolderPath: 'bins/2048',
      programName: '2048',
    });
  });

  it('puts a program above each internal crate that no program of the root reaches', () =>
  {
    const toolProject = buildProofToolProject(specProjectWithInternalCrates);

    expect(listProgramCrates(toolProject)).toMatchObject([
      { kind: 'program', name: 'serve', programName: 'serve' },
      { kind: 'program', name: 'program', programName: '2048' },
      { kind: 'generated-program', name: 'proof_root' },
    ]);
    expect(listPackagePrograms(toolProject)).toEqual(listProgramCrates(toolProject).slice(0, -1));
    expect(readDependencyNames(toolProject)).toMatchObject({ proof_root: ['std', 'acme__top___spare'] });
  });

  it('puts a program above an internal crate that a root which is one leaves over', () =>
  {
    const toolProject = buildProofToolProject(specProgramProjectWithInternalCrates);

    expect(listProgramCrates(toolProject)).toMatchObject([
      { kind: 'program', name: 'acme__app', programName: 'app' },
      { kind: 'generated-program', name: 'proof_root' },
    ]);
    expect(readDependencyNames(toolProject)).toMatchObject({ proof_root: ['std', 'acme__app___spare'] });
  });

  it('puts one program above the main crate of a library without a program and every internal crate', () =>
  {
    const toolProject = buildProofToolProject({ ...specProjectWithInternalCrates, programs: noPackagePrograms });

    expect(listProgramCrates(toolProject)).toMatchObject([{ kind: 'generated-program', name: 'proof_root' }]);
    expect(readDependencyNames(toolProject)).toMatchObject({
      proof_root: ['std', 'acme__top___codec', 'acme__top', 'acme__top___frame', 'acme__top___spare'],
    });
  });

  it('puts no program above internal crates that the programs of the root all reach', () =>
  {
    const toolProject = buildProofToolProject({
      crates: [
        buildSpecCrate('acme__top', {
          internalCrates: { found: [buildSpecInternalCrate('acme__top___frame')], faults: [] },
        }),
      ],
      programs: { found: [buildSpecProgram('serve', ['acme__top___frame'])], faults: [] },
    });

    expect(listProgramCrates(toolProject)).toMatchObject([{ kind: 'program', name: 'serve', programName: 'serve' }]);
  });

  it('gives a program another crate name where its longest name is the one of a package', () =>
  {
    const longestName = 'a'.repeat(64);
    const toolProject = buildProofToolProject({
      crates: [buildSpecCrate('program'), buildSpecCrate(longestName, { dependencyNames: ['program'] })],
      programs: { found: [buildSpecProgram(longestName), buildSpecProgram('std')], faults: [] },
    });

    expect(listProgramCrates(toolProject).map((crate) => crate.name)).toEqual(['program_1', 'program_2']);
  });

  it.each(['aux', 'com0', 'lpt9'])('names no crate like %s, a device of Windows', (programName) =>
  {
    const toolProject = buildProofToolProject({
      crates: [buildSpecCrate('acme__app')],
      programs: { found: [buildSpecProgram(programName), buildSpecProgram(`${programName}_all`)], faults: [] },
    });

    expect(listProgramCrates(toolProject)).toMatchObject([
      { kind: 'program', name: 'program', programName: programName },
      { kind: 'program', name: `${programName}_all`, programName: `${programName}_all` },
    ]);
  });

  it('gives the program a name no crate of the project has', () =>
  {
    const toolProject = buildProofToolProject({
      crates: [buildSpecCrate('proof_root'), buildSpecCrate('acme__top', { dependencyNames: ['proof_root'] })],
      programs: noPackagePrograms,
    });

    expect(listGeneratedProgramNames(toolProject)).toEqual(['proof_root_1']);
  });
});

describe('listSourceCrates and listRootSourceCrates', () =>
{
  it('leave out the program a proof generates, and the one of the root the crates of a dependency too', () =>
  {
    const toolProject = buildProofToolProject(specProjectWithInternalCrates);
    const rootNames = [
      'acme__top___codec',
      'acme__top',
      'acme__top___frame',
      'acme__top___spare',
      'serve',
      'program',
    ];

    expect(listGeneratedProgramNames(toolProject)).toEqual(['proof_root']);
    expect(listSourceCrates(toolProject).map((crate) => crate.name)).toEqual([
      'acme__base___table',
      'acme__base',
      ...rootNames,
    ]);
    expect(listRootSourceCrates(toolProject).map((crate) => crate.name)).toEqual(rootNames);
  });
});

describe('listUnlinkedLibraryNames', () =>
{
  it('names no program, also in the project of a proof, whose generated one no program of the package links', () =>
  {
    const toolProject = buildProofToolProject(specProjectWithInternalCrates);

    expect(listGeneratedProgramNames(toolProject)).toEqual(['proof_root']);
    expect(listUnlinkedLibraryNames(toolProject)).toEqual(['acme__top___spare']);
  });
});

const specTestToolProject = buildTestToolProject(
  {
    ...specProjectWithPrograms,
    crates: specProjectWithPrograms.crates.map((crate) =>
    {
      return crate.name === baseName ? { ...crate, version: versionSchema.parse('0.3.1-beta.2') } : crate;
    }),
  },
  { found: [testFileNameSchema.parse('volume')], faults: ['tests/a.rt is a link'] },
);

describe('buildTestToolProject', () =>
{
  it('puts the root and its programs where they stand in the package, and each dependency in a package of its own', () =>
  {
    const manifests = specTestToolProject.generatedFiles.map((file) =>
    {
      return [file.relativePath, rattleManifestSchema.parse(parseJsonText(file.text))];
    });

    expect(Object.fromEntries(manifests)).toEqual({
      'Rattle.json': {
        name: 'acme__top',
        version: '1.0.0',
        crates: {
          acme__top: { path: '.', deps: ['std', 'acme__middle'] },
          serve: { path: 'bins/serve', deps: ['std', 'acme__middle', 'acme__top'] },
          program: { path: 'bins/2048', deps: ['std', 'acme__middle', 'acme__top'] },
        },
        packages: {
          acme__base: { version: '0.3.1-beta.2', path: 'dependencies/acme__base' },
          acme__middle: { version: '1.0.0', path: 'dependencies/acme__middle' },
        },
      },
      'dependencies/acme__base/Rattle.json': {
        name: 'acme__base',
        version: '0.3.1-beta.2',
        crates: { acme__base: { path: '.', deps: ['std'] } },
      },
      'dependencies/acme__middle/Rattle.json': {
        name: 'acme__middle',
        version: '1.0.0',
        crates: { acme__middle: { path: '.', deps: ['std', 'acme__base'] } },
      },
    });
  });

  it('puts each internal crate where it stands in its package, that of a dependency in the manifest of that one', () =>
  {
    const toolProject = buildTestToolProject(specProjectWithInternalCrates, { found: [], faults: [] });
    const cratePaths = toolProject.generatedFiles.map((file) =>
    {
      const { crates } = rattleManifestSchema.parse(parseJsonText(file.text));

      return [file.relativePath, Object.fromEntries(Object.entries(crates).map(([name, { path }]) => [name, path]))];
    });

    expect(Object.fromEntries(cratePaths)).toEqual({
      'Rattle.json': {
        acme__top___codec: 'crates/codec',
        acme__top: '.',
        acme__top___frame: 'crates/frame',
        acme__top___spare: 'crates/spare',
        serve: 'bins/serve',
        program: 'bins/2048',
      },
      'dependencies/acme__base/Rattle.json': { acme__base___table: 'crates/table', acme__base: '.' },
    });
  });

  it('names no packages for a root without a dependency', () =>
  {
    const toolProject = buildTestToolProject(
      { crates: [buildSpecCrate('acme__base')], programs: noPackagePrograms },
      { found: [], faults: [] },
    );

    expect(toolProject.generatedFiles.map((file) => parseJsonText(file.text))).toEqual([
      { name: 'acme__base', version: '1.0.0', crates: { acme__base: { path: '.', deps: ['std'] } } },
    ]);
  });

  it('names the faults of the test files as errors of the root', () =>
  {
    expect(listProjectErrors({ toolProject: specTestToolProject, rootlessPackageNames: [] })).toEqual([
      { crateName: 'acme__top', message: 'tests/a.rt is a link', place: null },
    ]);
  });
});

describe('findAnsweringPackageNameOfFile and findSourcePlace, for a run of tests', () =>
{
  it.each([
    { file: 'src/lib.rt', packageName: 'acme__top', path: 'src/lib.rt' },
    { file: 'src/shapes/square.rt', packageName: 'acme__top', path: 'src/shapes/square.rt' },
    { file: 'tests/volume.rt', packageName: 'acme__top', path: 'tests/volume.rt' },
    {
      file: 'tests/dependencies/acme__base/src/a.rt',
      packageName: 'acme__top',
      path: 'tests/dependencies/acme__base/src/a.rt',
    },
    { file: 'bins/2048/src/main.rt', packageName: 'acme__top', path: 'bins/2048/src/main.rt' },
    { file: 'dependencies/acme__base/src/lib.rt', packageName: 'acme__base', path: 'src/lib.rt' },
    { file: 'dependencies/acme__middle/tests/a.rt', packageName: 'acme__middle', path: 'tests/a.rt' },
  ])('answers $packageName and $path for $file', ({ file, packageName, path }) =>
  {
    const answeringName = findAnsweringPackageNameOfFile(specTestToolProject, file);

    expect(answeringName).toBe(packageName);
    expect(findSourcePlace({
      toolProject: specTestToolProject,
      packageName: packageNameSchema.parse(packageName),
      toolPlace: { file: file, line: 4, column: 2 },
    })).toEqual({ path: path, line: 4, column: 2 });
  });

  it.each([
    '/work/project/src/lib.rt',
    '/toolchain/std/core.rt',
    'std/core/option.rt',
    'core/src/option.rt',
    'lib.rt',
    'src',
    'bins/other/src/main.rt',
    'dependencies/acme__other/src/lib.rt',
    'acme__base/src/lib.rt',
    'Rattle.json',
  ])('answers no package for %s', (file) =>
  {
    expect(findAnsweringPackageNameOfFile(specTestToolProject, file)).toBeNull();
    expect(findSourcePlace({
      toolProject: specTestToolProject,
      packageName: specTestToolProject.rootPackage.name,
      toolPlace: { file: file, line: 4, column: 2 },
    })).toBeNull();
  });

  it.each([
    { file: 'crates/spare/src/lib.rt', packageName: 'acme__top', path: 'crates/spare/src/lib.rt' },
    {
      file: 'dependencies/acme__base/crates/table/src/lib.rt',
      packageName: 'acme__base',
      path: 'crates/table/src/lib.rt',
    },
  ])('answers $packageName and $path for $file of an internal crate', ({ file, packageName, path }) =>
  {
    const toolProject = buildTestToolProject(specProjectWithInternalCrates, { found: [], faults: [] });

    expect(findAnsweringPackageNameOfFile(toolProject, file)).toBe(packageName);
    expect(findSourcePlace({
      toolProject: toolProject,
      packageName: packageNameSchema.parse(packageName),
      toolPlace: { file: file, line: 4, column: 2 },
    })).toEqual({ path: path, line: 4, column: 2 });
  });

  it('answers no package for a file of tests/ in the project of another command', () =>
  {
    expect(findAnsweringPackageNameOfFile(buildToolProject(specProject), 'tests/volume.rt')).toBeNull();
  });
});

describe('isProofSourcePath', () =>
{
  it.each([
    'src/BUILD.bazel',
    'src/shapes/build',
    'src/shapes/WORKSPACE',
    'src/rules.bzl',
  ])('leaves out %s, which every other command takes', (relativePath) =>
  {
    expect(isCrateSourcePath({ rootFilePath: 'src/lib.rt' }, relativePath)).toBe(true);
    expect(isProofSourcePath({ rootFilePath: 'src/lib.rt' }, relativePath)).toBe(false);
  });

  it.each([
    { relativePath: 'src/lib.rt', isTaken: true },
    { relativePath: 'src/builder.rt', isTaken: true },
    { relativePath: 'proofs/Square.antt', isTaken: true },
    { relativePath: 'src/main.rt', isTaken: false },
    { relativePath: 'proofs/notes.md', isTaken: false },
  ])('answers $isTaken for $relativePath, as for every other command', (testCase) =>
  {
    expect(isCrateSourcePath({ rootFilePath: 'src/lib.rt' }, testCase.relativePath)).toBe(testCase.isTaken);
    expect(isProofSourcePath({ rootFilePath: 'src/lib.rt' }, testCase.relativePath)).toBe(testCase.isTaken);
  });
});

describe('listUnsupportedSettings', () =>
{
  it('names each setting a crate declares that the tool stops on', () =>
  {
    const crate = buildSpecCrate('acme__base', { unprovedModules: ['io'], axioms: ['clock'], rootFilePath: 'lib.rt' });

    expect(listUnsupportedSettings(crate)).toEqual(['unproved', 'axioms', 'root']);
  });

  it('names none for a crate that declares nothing', () =>
  {
    expect(listUnsupportedSettings(buildSpecCrate('acme__base'))).toEqual([]);
  });
});

describe('listProjectErrors', () =>
{
  it('names a root file the tools do not know, a missing one, and a dependency that is a program', () =>
  {
    const toolProject = buildToolProject({
      crates: [
        buildSpecCrate('acme__app', { kind: 'program', rootFilePath: 'src/main.rt' }),
        buildSpecCrate('acme__base', { rootFilePath: 'lib.rt' }),
        buildSpecCrate('acme__top', { dependencyNames: ['acme__app', 'acme__base'] }),
      ],
      programs: noPackagePrograms,
    });

    const errors = listProjectErrors({
      toolProject: toolProject,
      rootlessPackageNames: [baseName, packageNameSchema.parse('acme__top')],
    });

    expect(errors).toEqual([
      {
        crateName: 'acme__base',
        message:
          'its root file is lib.rt, and the tools of Rattle take src/lib.rt, src/lib.rs, src/main.rt, src/main.rs alone',
        place: null,
      },
      {
        crateName: 'acme__top',
        message: 'the package holds no regular file at src/lib.rt, which it names as its root',
        place: null,
      },
      {
        crateName: 'acme__top',
        message: 'it depends on acme__app, which is a program, and a crate can depend on a library alone',
        place: null,
      },
    ]);
  });

  it('names what is wrong with the programs of the package as errors of the root', () =>
  {
    const toolProject = buildToolProject({
      ...specProject,
      programs: { found: [], faults: ['bins is a link'] },
    });

    expect(listProjectErrors({ toolProject: toolProject, rootlessPackageNames: [] })).toEqual([
      { crateName: 'acme__top', message: 'bins is a link', place: null },
    ]);
  });

  it('names what is wrong with the internal crates of each package as errors of that package', () =>
  {
    const toolProject = buildToolProject({
      crates: [
        buildSpecCrate('acme__base', { internalCrates: { found: [], faults: ['crates is a link'] } }),
        buildSpecCrate('acme__top', {
          dependencyNames: ['acme__base'],
          internalCrates: { found: [], faults: ['crates/a has no root file'] },
        }),
      ],
      programs: { found: [], faults: ['bins is a link'] },
    });

    expect(listProjectErrors({ toolProject: toolProject, rootlessPackageNames: [] })).toEqual([
      { crateName: 'acme__base', message: 'crates is a link', place: null },
      { crateName: 'acme__top', message: 'crates/a has no root file', place: null },
      { crateName: 'acme__top', message: 'bins is a link', place: null },
    ]);
  });
});

describe('findAnsweringPackageName', () =>
{
  it.each([
    { toolCrateName: 'acme__base', packageName: 'acme__base' },
    { toolCrateName: 'proof_root', packageName: 'acme__top' },
    { toolCrateName: 'std', packageName: null },
  ])('answers $packageName for $toolCrateName', (testCase) =>
  {
    expect(findAnsweringPackageName(buildProofToolProject(specProject), testCase.toolCrateName)).toBe(
      testCase.packageName,
    );
  });

  it('answers the root for the crate of a program beside it', () =>
  {
    expect(findAnsweringPackageName(buildProofToolProject(specProjectWithPrograms), 'program')).toBe('acme__top');
  });

  it.each([
    { toolCrateName: 'acme__base___table', packageName: 'acme__base' },
    { toolCrateName: 'acme__base___extra', packageName: null },
    { toolCrateName: 'acme__top___spare', packageName: 'acme__top' },
  ])('answers $packageName for the internal crate $toolCrateName', ({ toolCrateName, packageName }) =>
  {
    const toolProject = buildProofToolProject(specProjectWithInternalCrates);

    expect(findAnsweringPackageName(toolProject, toolCrateName)).toBe(packageName);
  });
});

describe('getDeclaringCrateName', () =>
{
  it.each([
    { functionName: 'acme__base::getpid', crateName: 'acme__base' },
    { functionName: 'acme__base___table::signals::kill', crateName: 'acme__base___table' },
    { functionName: 'std::exit', crateName: 'std' },
    { functionName: 'getpid', crateName: 'getpid' },
  ])('answers $crateName for $functionName', ({ functionName, crateName }) =>
  {
    expect(getDeclaringCrateName(functionName)).toBe(crateName);
  });
});

describe('correctProvingLine', () =>
{
  const toolProject = buildProofToolProject({
    crates: [
      buildSpecCrate('acme__base', { version: versionSchema.parse('0.3.1-beta.2') }),
      buildSpecCrate('acme__top', { dependencyNames: ['acme__base'] }),
    ],
    programs: noPackagePrograms,
  });

  it('names the version of the crate in place of that of the root', () =>
  {
    expect(correctProvingLine(toolProject, '     Proving acme__base v1.0.0 (acme__base)'))
      .toBe('     Proving acme__base v0.3.1-beta.2 (acme__base)');
  });

  it.each([
    '     Proving acme__top v1.0.0 (acme__top)',
    '     Proving proof_root v1.0.0 (proof_root)',
    '     Proving the program `proof_root` as a whole',
    '    Checking the proof kit of /toolchain',
  ])('leaves the line "%s" as it is', (line) =>
  {
    expect(correctProvingLine(toolProject, line)).toBe(line);
  });
});

describe('findSourcePlace', () =>
{
  const toolProject = buildToolProject(specProjectWithPrograms);

  it('answers a place relative to the crate, and the first column where the tool names none', () =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      packageName: baseName,
      toolPlace: { file: 'acme__base/src/lib.rt', line: 4, column: null },
    })).toEqual({ path: 'src/lib.rt', line: 4, column: 1 });
  });

  it('answers a place in a program relative to its package', () =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      packageName: packageNameSchema.parse('acme__top'),
      toolPlace: { file: 'program/src/main.rt', line: 4, column: 2 },
    })).toEqual({ path: 'bins/2048/src/main.rt', line: 4, column: 2 });
  });

  it.each([
    { packageName: 'acme__top', file: 'acme__top___codec/proofs/Lib.antt', path: 'crates/codec/proofs/Lib.antt' },
    { packageName: 'acme__base', file: 'acme__base___table/src/lib.rt', path: 'crates/table/src/lib.rt' },
    { packageName: 'acme__top', file: 'acme__base___table/src/lib.rt', path: null },
    { packageName: 'acme__top', file: 'acme__top___codec/../lib.rt', path: null },
  ])('answers $path in $packageName for $file of an internal crate', ({ packageName, file, path }) =>
  {
    const place = findSourcePlace({
      toolProject: buildToolProject(specProjectWithInternalCrates),
      packageName: packageNameSchema.parse(packageName),
      toolPlace: { file: file, line: 4, column: 2 },
    });

    expect(place).toEqual(path === null ? null : { path: path, line: 4, column: 2 });
  });

  it('takes a path with a line break, a space, or another odd character', () =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      packageName: baseName,
      toolPlace: { file: 'acme__base/src/..a\nb c\\\u202E...rt', line: 4, column: 1 },
    })).toEqual({ path: 'src/..a\nb c\\\u202E...rt', line: 4, column: 1 });
  });

  it.each([
    { packageName: 'acme__base', file: null, line: null, column: null },
    { packageName: 'acme__base', file: 'acme__base/src/lib.rt', line: null, column: null },
    { packageName: 'acme__base', file: 'acme__top/src/lib.rt', line: 4, column: 1 },
    { packageName: 'acme__base', file: 'serve/src/main.rt', line: 4, column: 1 },
    { packageName: 'acme__base', file: 'acme__base/../../lib.rt', line: 4, column: 1 },
    { packageName: 'acme__base', file: 'acme__base/src/..', line: 4, column: 1 },
    { packageName: 'acme__base', file: 'acme__base/./src/lib.rt', line: 4, column: 1 },
    { packageName: 'acme__base', file: 'acme__base//lib.rt', line: 4, column: 1 },
    { packageName: 'acme__base', file: 'acme__base/', line: 4, column: 1 },
    { packageName: 'acme__top', file: 'program/../lib.rt', line: 4, column: 1 },
  ])('answers none in $packageName for $file at the line $line', ({ packageName, ...toolPlace }) =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      packageName: packageNameSchema.parse(packageName),
      toolPlace: toolPlace,
    })).toBeNull();
  });
});
