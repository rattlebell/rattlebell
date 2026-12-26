import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildSpecCrate, specProject } from './spec-project.fixtures.ts';
import {
  buildToolProject,
  findAnsweringCrateName,
  findSourcePlace,
  isCrateSourcePath,
  isProofSourcePath,
  listProjectErrors,
  listUnsupportedSettings,
} from './tool-project.ts';

const baseName = packageNameSchema.parse('acme__base');

describe('buildToolProject', () =>
{
  it('names each crate of a library in one manifest, with a program above the root', () =>
  {
    const toolProject = buildToolProject(specProject);

    expect(toolProject.programName).toBe('proof_root');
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
    const app = buildSpecCrate('acme__app', { kind: 'program', rootFilePath: 'src/main.rt' });
    const toolProject = buildToolProject({ crates: [app] });

    expect(toolProject.programName).toBe('acme__app');
    expect(toolProject.generatedFiles.map((file) => file.relativePath)).toEqual(['Rattle.json']);
  });

  it('gives the program a name no crate of the project has', () =>
  {
    const toolProject = buildToolProject({
      crates: [buildSpecCrate('proof_root'), buildSpecCrate('acme__top', { dependencyNames: ['proof_root'] })],
    });

    expect(toolProject.programName).toBe('proof_root_1');
  });

  it('throws for a project without a crate, which only a caller at fault hands in', () =>
  {
    expect(() =>
    {
      return buildToolProject({ crates: [] });
    }).toThrow('A project holds no crate.');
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
});

describe('findAnsweringCrateName', () =>
{
  it.each([
    { toolCrateName: 'acme__base', crateName: 'acme__base' },
    { toolCrateName: 'proof_root', crateName: 'acme__top' },
    { toolCrateName: 'std', crateName: null },
  ])('answers $crateName for $toolCrateName', (testCase) =>
  {
    expect(findAnsweringCrateName(buildToolProject(specProject), testCase.toolCrateName)).toBe(testCase.crateName);
  });
});

describe('findSourcePlace', () =>
{
  it('answers a place relative to the crate, and the first column where the tool names none', () =>
  {
    expect(findSourcePlace(baseName, { file: 'acme__base/src/lib.rt', line: 4, column: null })).toEqual({
      path: 'src/lib.rt',
      line: 4,
      column: 1,
    });
  });

  it.each([
    { file: null, line: null, column: null },
    { file: 'acme__base/src/lib.rt', line: null, column: null },
    { file: 'acme__top/src/lib.rt', line: 4, column: 1 },
  ])('answers none for $file at the line $line', (toolPlace) =>
  {
    expect(findSourcePlace(baseName, toolPlace)).toBeNull();
  });
});
