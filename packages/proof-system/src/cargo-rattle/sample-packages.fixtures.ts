import type { PackageName } from '@rattlebell/contract/names';

import type { ProofPackage } from '../proof-project.ts';
import type { ProofProject } from '../proof-system.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';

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
    manifest: projectManifestSchema.parse({
      name: params.name,
      version: '1.2.0',
      description: 'A package of a spec.',
      license: 'MIT',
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

export const greetingPackage = buildGreetingPackage(`pub fn greeting_volume() -> u8
    ensures { result ≡ 1 }
{
    1
}
`);

// Its code takes in a file the package lacks.
export const greetingWithoutTextPackage = buildGreetingPackage(`pub fn greeting_text() -> &'static str {
    include_str!("greeting.txt")
}
`);

export const greetingTextPackage: SamplePackage = {
  ...greetingWithoutTextPackage,
  files: { ...greetingWithoutTextPackage.files, 'src/greeting.txt': 'Good morning\n' },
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

export const buildShoutPackageWith = (addedText: string): SamplePackage =>
{
  return buildShoutPackage(`${SHOUT_TEXT}\n${addedText}`);
};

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

  const result = buildProofProject({ rootName: rootName, packages: packages });

  if (result.kind !== 'built')
  {
    throw new Error(`A sample project ends in the fault ${result.kind}.`);
  }

  return result.project;
};
