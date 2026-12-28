import type { PackageName } from '@rattlebell/contract/names';

import type { ProofPackage } from '../proof-project.ts';
import type { ProofProject } from '../proof-system.ts';

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';

import { loadPackagePrograms } from '../package-programs.ts';
import { buildSpecManifest } from '../project-manifest.fixtures.ts';
import { buildProofProject } from '../proof-project.ts';
import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '../proofs-root.ts';

export const greetingName = packageNameSchema.parse('acme__greeting');
export const shoutName = packageNameSchema.parse('acme__shout');
export const appName = packageNameSchema.parse('acme__app');

export type SamplePackage = {
  manifest: ProofPackage['manifest'];
  // The text of each file, by its path within the package.
  files: Record<string, string>;
};

const buildSamplePackage = (params: {
  name: PackageName;
  rootFilePath: string;
  rootText: string;
  dependencyNames: PackageName[];
}): SamplePackage =>
{
  return {
    manifest: buildSpecManifest(params.name, {
      version: '1.2.0',
      root: params.rootFilePath,
      dependencies: Object.fromEntries(params.dependencyNames.map((name) => [name, '^1.0.0'])),
    }),
    files: { [params.rootFilePath]: params.rootText, [PROOFS_ROOT_PATH]: DEFAULT_TACTIC_PROOFS_TEXT },
  };
};

export const buildGreetingPackage = (rootText: string): SamplePackage =>
{
  return buildSamplePackage({
    name: greetingName,
    rootFilePath: 'src/lib.rt',
    rootText: rootText,
    dependencyNames: [],
  });
};

const GREETING_TEXT = `pub fn greeting_volume() -> u8
    ensures { result ≡ 1 }
{
    1
}
`;

export const greetingPackage = buildGreetingPackage(GREETING_TEXT);

// The proofs do not support the associated type of its trait yet.
export const greetingLenderPackage = buildGreetingPackage(`pub trait Lender {
    type Lent<'a, T> where Self: 'a, T: 'a;
    fn lend<'a, T>(&'a self, value: &'a T) -> Self::Lent<'a, T>;
}

${GREETING_TEXT}`);

// It builds alone, and no program can link it, since each program sets an allocator too.
export const greetingAllocatorPackage = buildGreetingPackage(`#[global_allocator]
static HEAP: std::alloc::Heap = std::alloc::Heap;

${GREETING_TEXT}`);

// Its code takes in a file the package lacks.
export const greetingWithoutTextPackage = buildGreetingPackage(`pub fn greeting_text() -> &'static str {
    include_str!("greeting.txt")
}
`);

export const greetingTextPackage: SamplePackage = {
  ...greetingWithoutTextPackage,
  files: { ...greetingWithoutTextPackage.files, 'src/greeting.txt': 'Good morning\n' },
};

const greetingWithoutBazelFilePackage = buildGreetingPackage(`pub fn greeting_text() -> &'static str {
    include_str!("BUILD")
}
`);

// Its code takes in a file with a name of Bazel, on which a proof stops.
export const greetingBazelFilePackage: SamplePackage = {
  ...greetingWithoutBazelFilePackage,
  files: { ...greetingWithoutBazelFilePackage.files, 'src/BUILD': 'Good morning\n' },
};

export const buildShoutPackage = (rootText: string): SamplePackage =>
{
  return buildSamplePackage({
    name: shoutName,
    rootFilePath: 'src/lib.rt',
    rootText: rootText,
    dependencyNames: [greetingName],
  });
};

const SHOUT_TEXT = `use acme__greeting::greeting_volume;

pub fn shout_volume() -> u8
    ensures { result ≡ 10 }
{
    greeting_volume() * 10
}
`;

export const shoutPackage = buildShoutPackage(SHOUT_TEXT);

// One file for each rule by which a proof leaves a file of a package out of the project of the tool.
export const shoutWithLeftOutFilesPackage: SamplePackage = {
  ...shoutPackage,
  files: {
    ...shoutPackage.files,
    'README.md': '# acme__shout\n',
    'src/main.rt': 'fn main() {}\n',
    'src/BUILD.bazel': 'exports_files(["lib.rt"])\n',
    'specs/NOTES.md': 'The volume is ten times the greeting.\n',
    'proofs/.draft.antt': 'a draft\n',
    'src/.draft/a.rt': 'a draft\n',
  },
};

export const buildShoutPackageWith = (addedText: string): SamplePackage =>
{
  return buildShoutPackage(`${SHOUT_TEXT}\n${addedText}`);
};

// The package with the programs, by their names, each with the text of its root file.
export const addPrograms = (samplePackage: SamplePackage, rootTexts: Record<string, string>): SamplePackage =>
{
  const programFiles = Object.entries(rootTexts).flatMap(([name, rootText]): [string, string][] =>
  {
    return [
      [`bins/${name}/src/main.rt`, rootText],
      [`bins/${name}/${PROOFS_ROOT_PATH}`, DEFAULT_TACTIC_PROOFS_TEXT],
    ];
  });

  return { ...samplePackage, files: { ...samplePackage.files, ...Object.fromEntries(programFiles) } };
};

// The second uses the dependency of its package too, and its name is no name of a crate.
export const shoutWithProgramsPackage = addPrograms(shoutPackage, {
  serve: `use acme__shout::shout_volume;

fn main() -> u8 {
    shout_volume()
}
`,
  2048: `use acme__greeting::greeting_volume;
use acme__shout::shout_volume;

fn main() -> u8 {
    shout_volume() + greeting_volume()
}
`,
});

// The compiler advises against its code, which it denies itself, and against its contract.
export const greetingLintedPackage = buildGreetingPackage(`#![deny(unused_variables)]

pub fn greeting_volume() -> u8
    ensures { ⊤ }
{
    let extra = 1;
    1
}
`);

// It has lints of its own of each kind, beside those of the program.
export const shoutLintedPackage = addPrograms(
  buildShoutPackage(`#![deny(unused_variables)]

use acme__greeting::greeting_volume;
use std::collections::BTreeMap;

pub fn shout_volume(factor: u8) -> u8
    ensures { ⊤ }
{
    greeting_volume() * 10
}
`),
  {
    serve: `use acme__shout::shout_volume;

fn serve_volume(guests: u8) -> u8
    requires { ⊥ }
{
    shout_volume(guests)
}

fn helper() {}

fn main() -> u8 {
    serve_volume(2)
}
`,
  },
);

// It marks its function for the crates that use it, and has a lint of its own.
export const greetingDeprecatedPackage = buildGreetingPackage(`#[deprecated(note = "take shout_volume")]
pub fn greeting_volume() -> u8 {
    let extra = 1;
    1
}
`);

// Its code uses what the dependency marks, and its program what the package itself marks.
export const shoutAcrossCratesPackage = addPrograms(
  buildShoutPackage(`#[must_use]
pub fn shout_volume() -> u8 {
    acme__greeting::greeting_volume() * 10
}
`),
  {
    serve: `use acme__shout::shout_volume;

fn main() {
    shout_volume();
}
`,
  },
);

export const buildAppPackage = (rootText: string): SamplePackage =>
{
  return buildSamplePackage({
    name: appName,
    rootFilePath: 'src/main.rt',
    rootText: rootText,
    dependencyNames: [shoutName],
  });
};

export const appPackage = buildAppPackage(`use acme__shout::shout_volume;

fn main() -> u8 {
    shout_volume()
}
`);

export const shapesName = packageNameSchema.parse('acme__shapes');

// A function of each kind whose contract reads in a way of its own.
export const shapesPackage = buildSamplePackage({
  name: shapesName,
  rootFilePath: 'src/lib.rt',
  rootText: `type Side = u32;

pub trait Shape {
    fn width(&self) -> Side
        ensures positive { result ≥ 1 };
}

pub struct Square {
    side: Side,
}

impl Shape for Square {
    fn width(&self) -> Side {
        self.side + 1
    }
}

#[total]
pub fn half(length: Side, (_, _): (bool, bool)) -> Side
    requires { length ≤ 100 }
    ensures { result ≤ length }
{
    length / 2
}

fn clear(sides: &mut [Side]) {}

unsafe extern "C" {
    safe fn getpid() -> i32;
}
`,
  dependencyNames: [],
});

// Writes each package into a folder of its own below the one given; the last package is the root of the project.
export const writeSampleProject = async (folderPath: string, samplePackages: SamplePackage[]): Promise<ProofProject> =>
{
  const packages: ProofPackage[] = [];

  for (const samplePackage of samplePackages)
  {
    const packageFolderPath = join(folderPath, samplePackage.manifest.name);

    // Also for a package without files.
    await mkdir(packageFolderPath, { recursive: true });
    await writeFolderFiles(packageFolderPath, samplePackage.files);

    packages.push({ manifest: samplePackage.manifest, folderPath: packageFolderPath });
  }

  const rootName = packages.at(-1)?.manifest.name;

  if (rootName === undefined)
  {
    throw new Error('A sample project holds no package.');
  }

  const result = buildProofProject({
    rootName: rootName,
    packages: packages,
    programs: await loadPackagePrograms(join(folderPath, rootName)),
  });

  if (result.kind !== 'built')
  {
    throw new Error(`A sample project ends in the fault ${result.kind}.`);
  }

  return result.project;
};
