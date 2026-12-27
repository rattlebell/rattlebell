import type { PackageName } from '@rattlebell/contract/names';

import type { ProofPackage } from '../proof-project.ts';
import type { ProofProject } from '../proof-system.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { packageNameSchema } from '@rattlebell/contract/names';

import { loadPackagePrograms } from '../package-programs.ts';
import { buildSpecManifest } from '../project-manifest.fixtures.ts';
import { buildProofProject } from '../proof-project.ts';

export const greetingName = packageNameSchema.parse('acme__greeting');
export const shoutName = packageNameSchema.parse('acme__shout');
export const appName = packageNameSchema.parse('acme__app');

export type SamplePackage = {
  manifest: ProofPackage['manifest'];
  // The text of each file, by its path within the package.
  files: Record<string, string>;
};

// Lets the tool prove by itself each goal of the package that follows from its hypotheses.
const DEFAULT_TACTIC_TEXT = `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
`;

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
    files: { [params.rootFilePath]: params.rootText, 'proofs/Lib.antt': DEFAULT_TACTIC_TEXT },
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
export const leftOutFiles: Record<string, string> = {
  'README.md': '# acme__shout\n',
  'src/main.rt': 'fn main() {}\n',
  'src/BUILD.bazel': 'exports_files(["lib.rt"])\n',
  'specs/NOTES.md': 'The volume is ten times the greeting.\n',
  'proofs/.draft.antt': 'a draft\n',
  'src/.draft/a.rt': 'a draft\n',
};

export const shoutWithLeftOutFilesPackage: SamplePackage = {
  ...shoutPackage,
  files: { ...shoutPackage.files, ...leftOutFiles },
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
      [`bins/${name}/proofs/Lib.antt`, DEFAULT_TACTIC_TEXT],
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

    await mkdir(packageFolderPath, { recursive: true });

    for (const [relativePath, text] of Object.entries(samplePackage.files))
    {
      const filePath = join(packageFolderPath, relativePath);

      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, text);
    }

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
