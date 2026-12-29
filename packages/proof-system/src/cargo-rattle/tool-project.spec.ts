import { parseJsonText } from '@rattlebell/contract/json-text';
import { packageNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { rattleManifestSchema } from '@rattlebell/contract/rattle-manifest';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { noPackagePrograms } from '../package-programs.ts';
import { buildSpecCrate } from '../proof-crate.fixtures.ts';
import { buildSpecProgram, specProgramProject, specProject, specProjectWithPrograms } from './spec-project.fixtures.ts';
import {
  buildProofToolProject,
  buildTestToolProject,
  buildToolProject,
  correctProvingLine,
  findAnsweringCrateName,
  findAnsweringCrateNameOfFile,
  findSourcePlace,
  isCrateSourcePath,
  isProofSourcePath,
  listLinkedPrograms,
  listProjectErrors,
  listUnsupportedSettings,
} from './tool-project.ts';

const baseName = packageNameSchema.parse('acme__base');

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

    expect(toolProject.generatedProgramName).toBeNull();
    expect(otherFiles).toEqual([]);
    expect(manifestFile?.relativePath).toBe('Rattle.json');

    const manifest = rattleManifestSchema.parse(parseJsonText(manifestFile?.text ?? ''));

    expect(Object.keys(manifest.crates)).toEqual(testCase.crateNames);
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

    expect(toolProject.generatedProgramName).toBe('proof_root');
    expect(listLinkedPrograms(toolProject)).toEqual([{ crateName: 'proof_root', name: null }]);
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

    expect(toolProject.generatedProgramName).toBeNull();
    expect(listLinkedPrograms(toolProject)).toEqual([{ crateName: 'acme__app', name: 'app' }]);
    expect(toolProject.generatedFiles).toEqual(buildToolProject(specProgramProject).generatedFiles);
  });

  it('puts no program above a library that has programs beside it, each a crate that uses the library', () =>
  {
    const toolProject = buildProofToolProject(specProjectWithPrograms);

    expect(toolProject.generatedProgramName).toBeNull();
    expect(listLinkedPrograms(toolProject)).toEqual([
      { crateName: 'serve', name: 'serve' },
      { crateName: 'program', name: '2048' },
    ]);
    expect(toolProject.programs[1]?.crate).toEqual({
      name: 'program',
      version: '1.0.0',
      kind: 'program',
      folderPath: '/packages/acme__top/bins/2048',
      rootFilePath: 'src/main.rt',
      dependencyNames: ['acme__middle', 'acme__top'],
      unprovedModules: [],
      axioms: [],
    });
  });

  it('gives a program another crate name where its longest name is the one of a package', () =>
  {
    const longestName = 'a'.repeat(64);
    const toolProject = buildProofToolProject({
      crates: [buildSpecCrate('program'), buildSpecCrate(longestName, { dependencyNames: ['program'] })],
      programs: { found: [buildSpecProgram(longestName), buildSpecProgram('std')], faults: [] },
    });

    expect(toolProject.programs.map((program) => program.crate.name)).toEqual(['program_1', 'program_2']);
  });

  it.each(['aux', 'com0', 'lpt9'])('names no crate like %s, a device of Windows', (programName) =>
  {
    const toolProject = buildProofToolProject({
      crates: [buildSpecCrate('acme__app')],
      programs: { found: [buildSpecProgram(programName), buildSpecProgram(`${programName}_all`)], faults: [] },
    });

    expect(listLinkedPrograms(toolProject)).toEqual([
      { crateName: 'program', name: programName },
      { crateName: `${programName}_all`, name: `${programName}_all` },
    ]);
  });

  it('gives the program a name no crate of the project has', () =>
  {
    const toolProject = buildProofToolProject({
      crates: [buildSpecCrate('proof_root'), buildSpecCrate('acme__top', { dependencyNames: ['proof_root'] })],
      programs: noPackagePrograms,
    });

    expect(toolProject.generatedProgramName).toBe('proof_root_1');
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
    expect(listProjectErrors({ toolProject: specTestToolProject, rootlessCrateNames: [] })).toEqual([
      { crateName: 'acme__top', message: 'tests/a.rt is a link', place: null },
    ]);
  });
});

describe('findAnsweringCrateNameOfFile and findSourcePlace, for a run of tests', () =>
{
  it.each([
    { file: 'src/lib.rt', crateName: 'acme__top', path: 'src/lib.rt' },
    { file: 'src/shapes/square.rt', crateName: 'acme__top', path: 'src/shapes/square.rt' },
    { file: 'tests/volume.rt', crateName: 'acme__top', path: 'tests/volume.rt' },
    {
      file: 'tests/dependencies/acme__base/src/a.rt',
      crateName: 'acme__top',
      path: 'tests/dependencies/acme__base/src/a.rt',
    },
    { file: 'bins/2048/src/main.rt', crateName: 'acme__top', path: 'bins/2048/src/main.rt' },
    { file: 'dependencies/acme__base/src/lib.rt', crateName: 'acme__base', path: 'src/lib.rt' },
    { file: 'dependencies/acme__middle/tests/a.rt', crateName: 'acme__middle', path: 'tests/a.rt' },
  ])('answers $crateName and $path for $file', ({ file, crateName, path }) =>
  {
    const answeringName = findAnsweringCrateNameOfFile(specTestToolProject, file);

    expect(answeringName).toBe(crateName);
    expect(findSourcePlace({
      toolProject: specTestToolProject,
      crateName: packageNameSchema.parse(crateName),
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
  ])('answers no crate for %s', (file) =>
  {
    expect(findAnsweringCrateNameOfFile(specTestToolProject, file)).toBeNull();
    expect(findSourcePlace({
      toolProject: specTestToolProject,
      crateName: specTestToolProject.rootCrate.name,
      toolPlace: { file: file, line: 4, column: 2 },
    })).toBeNull();
  });

  it('answers no crate for a file of tests/ in the project of another command', () =>
  {
    expect(findAnsweringCrateNameOfFile(buildToolProject(specProject), 'tests/volume.rt')).toBeNull();
  });
});

describe('isCrateSourcePath', () =>
{
  it.each([
    'src/lib.rt',
    'src/shapes/square.rt',
    'src/shapes/lib.rt',
    'src/square.rs',
    'src/usage.md',
    'src/shapes/table.json',
    'src/lib.antt',
    'src/.banner',
    'specs/Square.antt',
    'lemmas/Square.antt',
    'proofs/shapes/Square.antt',
  ])('takes %s', (relativePath) =>
  {
    expect(isCrateSourcePath({ rootFilePath: 'src/lib.rt' }, relativePath)).toBe(true);
  });

  it.each([
    'src/main.rt',
    'src/lib.rs',
    'specs/MODULE.bazel',
    'proofs/lib.rt',
    'proofs/notes.md',
    'Rattle.json',
    'rattlebell.json',
    'usage.md',
    'BUILD.bazel',
    'tests/lib.rt',
    'srcs/square.rt',
    'proofs/.Draft.antt',
  ])('leaves out %s', (relativePath) =>
  {
    expect(isCrateSourcePath({ rootFilePath: 'src/lib.rt' }, relativePath)).toBe(false);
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
      rootlessCrateNames: [baseName, packageNameSchema.parse('acme__top')],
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

    expect(listProjectErrors({ toolProject: toolProject, rootlessCrateNames: [] })).toEqual([
      { crateName: 'acme__top', message: 'bins is a link', place: null },
    ]);
  });
});

describe('findAnsweringCrateName', () =>
{
  it.each([
    { toolCrateName: 'acme__base', crateName: 'acme__base' },
    { toolCrateName: 'proof_root', crateName: 'acme__top' },
    { toolCrateName: 'std', crateName: null },
  ])('answers $crateName for $toolCrateName', (testCase) =>
  {
    expect(findAnsweringCrateName(buildProofToolProject(specProject), testCase.toolCrateName)).toBe(testCase.crateName);
  });

  it('answers the root for the crate of a program beside it', () =>
  {
    expect(findAnsweringCrateName(buildProofToolProject(specProjectWithPrograms), 'program')).toBe('acme__top');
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
      crateName: baseName,
      toolPlace: { file: 'acme__base/src/lib.rt', line: 4, column: null },
    })).toEqual({ path: 'src/lib.rt', line: 4, column: 1 });
  });

  it('answers a place in a program relative to its package', () =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      crateName: packageNameSchema.parse('acme__top'),
      toolPlace: { file: 'program/src/main.rt', line: 4, column: 2 },
    })).toEqual({ path: 'bins/2048/src/main.rt', line: 4, column: 2 });
  });

  it('takes a path with a line break, a space, or another odd character', () =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      crateName: baseName,
      toolPlace: { file: 'acme__base/src/..a\nb c\\\u202E...rt', line: 4, column: 1 },
    })).toEqual({ path: 'src/..a\nb c\\\u202E...rt', line: 4, column: 1 });
  });

  it.each([
    { crateName: 'acme__base', file: null, line: null, column: null },
    { crateName: 'acme__base', file: 'acme__base/src/lib.rt', line: null, column: null },
    { crateName: 'acme__base', file: 'acme__top/src/lib.rt', line: 4, column: 1 },
    { crateName: 'acme__base', file: 'serve/src/main.rt', line: 4, column: 1 },
    { crateName: 'acme__base', file: 'acme__base/../../lib.rt', line: 4, column: 1 },
    { crateName: 'acme__base', file: 'acme__base/src/..', line: 4, column: 1 },
    { crateName: 'acme__base', file: 'acme__base/./src/lib.rt', line: 4, column: 1 },
    { crateName: 'acme__base', file: 'acme__base//lib.rt', line: 4, column: 1 },
    { crateName: 'acme__base', file: 'acme__base/', line: 4, column: 1 },
    { crateName: 'acme__top', file: 'program/../lib.rt', line: 4, column: 1 },
  ])('answers none in $crateName for $file at the line $line', ({ crateName, ...toolPlace }) =>
  {
    expect(findSourcePlace({
      toolProject: toolProject,
      crateName: packageNameSchema.parse(crateName),
      toolPlace: toolPlace,
    })).toBeNull();
  });
});
