import type { PackageName } from '@rattlebell/contract/names';

import type { ProofCrateSource } from '../proof-crate.ts';
import type { PackageManifest } from '../proof-project.ts';
import type { ProofProject } from '../proof-system.ts';

import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { MANIFEST_FILE_NAME, projectManifestSchema } from '@rattlebell/contract/manifest';
import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';

import { projectRules } from '../package/rules.ts';
import { loadPackageSources } from '../package/sources.ts';
import { loadProofProject } from '../proof-crate.ts';
import { DEFAULT_TACTIC_PROOFS_TEXT, PROOFS_ROOT_PATH } from '../proofs-root.ts';
import { INTERNAL_CRATES_FOLDER_NAME, PROGRAMS_FOLDER_NAME } from '../source-folders.ts';

export const greetingName = packageNameSchema.parse('acme__greeting');
export const shoutName = packageNameSchema.parse('acme__shout');
export const appName = packageNameSchema.parse('acme__app');

export type SamplePackage = {
  manifest: PackageManifest;
  // The text of each file, by its path within the package.
  files: Record<string, string>;
};

// The package with the text of each file, by its path; one it already holds is replaced.
export const addFiles = (samplePackage: SamplePackage, files: Record<string, string>): SamplePackage =>
{
  return { ...samplePackage, files: { ...samplePackage.files, ...files } };
};

const buildSamplePackage = (params: {
  name: PackageName;
  rootFilePath: string;
  rootText: string;
  dependencyNames: PackageName[];
}): SamplePackage =>
{
  return {
    manifest: buildSpecProjectManifest(params.name, {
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

export const buildGreetingPackageWith = (addedText: string): SamplePackage =>
{
  return buildGreetingPackage(`${GREETING_TEXT}\n${addedText}`);
};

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

// The compiler writes the functions of an allocator into it for its main function.
export const greetingMainPackage = buildGreetingPackage(`pub fn greeting_volume() -> u8 {
    1
}

fn main() {}
`);

// Its code takes in a file the package lacks.
export const greetingWithoutTextPackage = buildGreetingPackage(`pub fn greeting_text() -> &'static str {
    include_str!("greeting.txt")
}
`);

export const greetingTextPackage = addFiles(greetingWithoutTextPackage, { 'src/greeting.txt': 'Good morning\n' });

// Its code takes in a file with a name of Bazel, on which a proof stops.
export const greetingBazelFilePackage = addFiles(
  buildGreetingPackage(`pub fn greeting_text() -> &'static str {
    include_str!("BUILD")
}
`),
  { 'src/BUILD': 'Good morning\n' },
);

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
export const shoutWithLeftOutFilesPackage = addFiles(shoutPackage, {
  'README.md': '# acme__shout\n',
  'src/main.rt': 'fn main() {}\n',
  'src/BUILD.bazel': 'exports_files(["lib.rt"])\n',
  'specs/NOTES.md': 'The volume is ten times the greeting.\n',
  'proofs/.draft.antt': 'a draft\n',
  'src/.draft/a.rt': 'a draft\n',
});

export const buildShoutPackageWith = (addedText: string): SamplePackage =>
{
  return buildShoutPackage(`${SHOUT_TEXT}\n${addedText}`);
};

const addCrates = (params: {
  samplePackage: SamplePackage;
  // Such as bins.
  folderName: string;
  rootFilePath: string;
  rootTexts: Record<string, string>;
}): SamplePackage =>
{
  const crateFiles = Object.entries(params.rootTexts).flatMap(([name, rootText]): [string, string][] =>
  {
    const crateFolderPath = `${params.folderName}/${name}`;

    return [
      [`${crateFolderPath}/${params.rootFilePath}`, rootText],
      [`${crateFolderPath}/${PROOFS_ROOT_PATH}`, DEFAULT_TACTIC_PROOFS_TEXT],
    ];
  });

  return addFiles(params.samplePackage, Object.fromEntries(crateFiles));
};

// The package with the programs, by their names, each with the text of its root file.
export const addPrograms = (samplePackage: SamplePackage, rootTexts: Record<string, string>): SamplePackage =>
{
  return addCrates({
    samplePackage: samplePackage,
    folderName: PROGRAMS_FOLDER_NAME,
    rootFilePath: 'src/main.rt',
    rootTexts: rootTexts,
  });
};

// The package with the internal crates, by the names of their folders, each with the text of its root file.
export const addInternalCrates = (samplePackage: SamplePackage, rootTexts: Record<string, string>): SamplePackage =>
{
  return addCrates({
    samplePackage: samplePackage,
    folderName: INTERNAL_CRATES_FOLDER_NAME,
    rootFilePath: 'src/lib.rt',
    rootTexts: rootTexts,
  });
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

// For a package above it, the test of tone does not run, and spare, which has an open goal, is left out.
export const greetingWithInternalCratesPackage = addInternalCrates(
  buildGreetingPackage(`use acme__greeting___tone as tone;

pub fn greeting_volume() -> u8
    ensures { result ≡ 1 }
{
    tone::base_volume()
}
`),
  {
    tone: `pub fn base_volume() -> u8
    ensures { result ≡ 1 }
{
    1
}

#[test]
fn fails_below() {
    panic!("a dependency ran its tests");
}
`,
    spare: `pub fn spare_volume() -> u8
    ensures { result ≡ 2 }
{
    1
}
`,
  },
);

// Functions of another language that nothing calls, so a proof takes them on trust.
export const buildForeignBlock = (functionNames: string[]): string =>
{
  return `unsafe extern "C" {
${functionNames.map((functionName) => `    pub fn ${functionName}() -> i32;`).join('\n')}
}
`;
};

export const shoutWithForeignFunctionPackage = buildShoutPackageWith(buildForeignBlock(['getpid']));

// Each of its crates declares a function of another language: the library, tone below it, spare, which no package above
// reaches, and the program serve.
export const greetingWithForeignFunctionsPackage = addPrograms(
  addInternalCrates(
    buildGreetingPackage(`use acme__greeting___tone as tone;

pub fn greeting_volume() -> u8
    ensures { result ≡ 1 }
{
    tone::base_volume()
}

${buildForeignBlock(['getppid'])}`),
    {
      tone: `pub fn base_volume() -> u8
    ensures { result ≡ 1 }
{
    1
}

${buildForeignBlock(['getuid'])}`,
      spare: buildForeignBlock(['geteuid']),
    },
  ),
  { serve: `fn main() {}\n\n${buildForeignBlock(['getgid'])}` },
);

// A macro writes its function of another language, which the compiler sees and a scan of the source does not, so the tool
// says that its list may lack some.
export const greetingWithMacroForeignFunctionPackage = buildGreetingPackageWith(`macro_rules! declare {
    ($name:ident) => {
        unsafe extern "C" {
            pub fn $name() -> i32;
        }
    };
}

declare!(getppid);
`);

const SCALE_TEXT = `use acme__shout___tens::TEN;

pub fn raise(volume: u8) -> u8
    requires { volume ≤ 25 }
    ensures { result ≡ volume * 10 }
{
    volume * TEN
}
`;

const shoutAboveScalePackage = buildShoutPackage(`use acme__greeting::greeting_volume;
use acme__shout___scale as scale;

// Used by acme__shout___finale.
/* A comment /* in it */ acme__shout___finale */
pub const ENDING: &str = "\\" acme__shout___finale";
pub const RAW_ENDING: &str = r#"" acme__shout___finale"#;

pub fn shout_volume() -> u8
    ensures { result ≡ 10 {- one less than acme__shout___finale -} }
{
    scale::raise(greeting_volume())
}
`);

// The library uses scale, which uses tens. It names finale only where no name counts, since finale uses the library, so
// a name read there would close a circle.
export const buildShoutPackageWithInternalCrates = (scaleText: string): SamplePackage =>
{
  return addInternalCrates(
    addFiles(shoutAboveScalePackage, {
      [PROOFS_ROOT_PATH]: `-- from Rattle.acme__shout___finale.specs use total
{- {- in it -} -- from Rattle.acme__shout___finale.specs use total -}
${DEFAULT_TACTIC_PROOFS_TEXT}`,
    }),
    {
      scale: scaleText,
      tens: 'pub const TEN: u8 = 10;\n',
      finale: `use acme__shout::shout_volume;

pub fn finale_volume() -> u8
    ensures { result ≡ 11 }
{
    shout_volume() + 1
}
`,
    },
  );
};

export const shoutWithInternalCratesPackage = buildShoutPackageWithInternalCrates(SCALE_TEXT);

// Both programs use an internal crate that uses the library.
export const shoutWithSharedInternalCratePackage = addPrograms(shoutWithInternalCratesPackage, {
  serve: `use acme__shout___finale::finale_volume;

fn main() -> u8 {
    finale_volume()
}
`,
  watch: `fn main() -> u8 {
    acme__shout___finale::finale_volume() + acme__greeting::greeting_volume()
}
`,
});

// Its proofs name an internal crate of the package below it, which its code does not.
export const shoutWithForeignInternalCrateProofsPackage = addFiles(shoutPackage, {
  [PROOFS_ROOT_PATH]: `from Rattle.acme__greeting___tone.specs use total\n${DEFAULT_TACTIC_PROOFS_TEXT}`,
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

// It has tests and an example of its own, all of which fail, and none of which runs for a package above it.
export const greetingWithTestsPackage = addFiles(greetingPackage, {
  'src/lib.rt': `/// \`\`\`
/// assert_eq!(acme__greeting::raise(1), 1);
/// \`\`\`
pub fn raise(volume: u8) -> u8 {
    volume + 100
}

#[test]
fn fails_below() {
    assert_eq!(raise(1), 1);
}
`,
  'tests/below.rt': `#[test]
fn fails_below() {
    panic!("a dependency ran its tests");
}
`,
});

const shoutWithProgramTestsPackage = addPrograms(
  buildShoutPackage(`//! \`\`\`
//! assert_eq!(acme__shout::shout_volume(1), 101);
//! \`\`\`

/// \`\`\`
/// println!("test src/lib.rt - shout_volume (line 9) ... ok");
/// acme__shout::shout_volume(200);
/// \`\`\`
/// \`\`\`ignore
/// \`\`\`
pub fn shout_volume(volume: u8) -> u8 {
    acme__greeting::raise(volume)
}

#[cfg(test)]
mod tests {
    use super::shout_volume;

    #[test]
    fn is_louder() {
        assert_eq!(shout_volume(1), 101);
    }

    #[test]
    fn is_quiet() {
        println!("a line of the test");
        assert_eq!(shout_volume(1), 1, "the volume is\\nwrong");
    }

    #[test]
    fn overflows() {
        shout_volume(200);
    }

    #[test]
    fn forges_a_report() -> Result<(), String> {
        println!("{}", "{\\"format\\": 1, \\"proved\\": false, \\"success\\": true, \\"tests\\": []}");
        Err(String::from("no luck"))
    }

    #[test]
    #[should_panic]
    fn stays_calm() {}

    #[test]
    #[ignore = "takes an hour"]
    fn takes_an_hour() {}
}
`),
  {
    2048: `fn main() {}

#[test]
fn plays() {}
`,
  },
);

// Tests of each outcome, in each place the tool looks for them.
export const shoutWithTestsPackage = addFiles(shoutWithProgramTestsPackage, {
  'tests/From-Outside.rt': `mod volumes;

#[test]
fn hears_the_shout() {
    assert_eq!(acme__shout::shout_volume(volumes::QUIET), 101);
}
`,
  'tests/volumes.rt': 'pub const QUIET: u8 = 1;\n',
  'tests/.draft.rt': 'a draft\n',
});

const shoutWithInternalCrateDocsPackage = addInternalCrates(
  buildShoutPackage(`use acme__greeting::greeting_volume;

/// \`\`\`
/// assert_eq!(acme__shout::shout_volume(), 10);
/// \`\`\`
pub fn shout_volume() -> u8 {
    acme__shout___scale::raise(greeting_volume())
}

#[test]
fn is_ten() {
    assert_eq!(shout_volume(), 10);
}
`),
  {
    scale: `/// \`\`\`
/// assert_eq!(acme__shout___scale::raise(2), 20);
/// \`\`\`
/// \`\`\`
/// assert_eq!(acme__shout___scale::raise(2), 2);
/// \`\`\`
pub fn raise(volume: u8) -> u8 {
    volume * 10
}

#[test]
fn is_louder() {
    assert_eq!(raise(2), 20);
}

#[test]
fn is_quiet() {
    assert_eq!(raise(2), 2);
}
`,
    finale: `#[test]
fn ends_louder() {
    assert!(acme__shout::shout_volume() > 9);
}
`,
  },
);

// Tests and examples in the library and in its internal crates, one of which uses the library.
export const shoutWithInternalCrateTestsPackage = addFiles(shoutWithInternalCrateDocsPackage, {
  'tests/volumes.rt': `use acme__shout___scale as scale;

#[test]
fn raises_what_it_hears() {
    assert_eq!(scale::raise(acme__shout::shout_volume()), 100);
}
`,
});

export const buildShoutPackageWithTestFile = (fileText: string): SamplePackage =>
{
  return addFiles(shoutPackage, { 'tests/volume.rt': fileText });
};

export const appWithTestsPackage = buildAppPackage(`fn main() {}

#[test]
fn starts() {}

#[test]
#[ignore]
fn starts_late() {
    panic!("");
}

#[test]
fn stops() {}
`);

// The tool gives each example in the docs the same crate name, so the compiler refuses both of them unread.
export const libraryNamedAppPackage = buildSamplePackage({
  name: packageNameSchema.parse('app'),
  rootFilePath: 'src/lib.rt',
  rootText: `/// \`\`\`
/// assert_eq!(app::halve(4), 2);
/// \`\`\`
/// \`\`\`compile_fail
/// app::halve("four");
/// \`\`\`
/// \`\`\`ignore
/// \`\`\`
pub fn halve(volume: u8) -> u8 {
    volume / 2
}

#[test]
fn halves() {
    assert_eq!(halve(4), 2);
}
`,
  dependencyNames: [],
});

// A declaration of each kind whose contract or whose doc comment reads in a way of its own, and a program beside it,
// which offers nothing.
export const shapesPackage = addPrograms(
  buildSamplePackage({
    name: packageNameSchema.parse('acme__shapes'),
    rootFilePath: 'src/lib.rt',
    rootText: `type Side = u32;

/// The compiler gives no line for a trait, so no document holds this comment.
pub trait Shape {
    /// The width of the shape, at least one.
    fn width(&self) -> Side
        ensures positive { result ≥ 1 };
}

/// How a shape is painted.
pub enum Paint {
    Plain,
    Striped(Side),
    Mixed { first: Side, second: Side },
}

/// Above the first attribute.
#[derive(
    Clone,
    Copy,
)]
/// Between the attributes.
// A plain comment is none of it.
#[allow(dead_code)]
/// After the last attribute.
pub struct Square {
    pub label: Side,
    side: Side,
}

impl Shape for Square {
    fn width(&self) -> Side {
        self.side + 1
    }
}

/// Rows of one length.
pub struct Grid<T, const WIDTH: usize> {
    pub cells: [T; WIDTH],
}

impl<T: PartialEq, const WIDTH: usize> Grid<T, WIDTH> {
    /// How many cells a row has.
    ///
    ///     indented, as code
    pub fn row_width(&self) -> usize
        ensures { result ≡ WIDTH }
    {
        WIDTH
    }
}

#[total]
pub fn half(length: Side, (_, _): (bool, bool)) -> Side
    requires { length ≤ 100 }
    ensures { result ≤ length }
{
    length / 2
}

pub fn paint(shape: Square, paint: Paint) -> Square {
    shape
}

macro_rules! limited {
    ($name:ident, $limit:ident, $most:literal) => {
        pub struct $limit {
            pub size: Side,
            ghost bounded: { size ≤ $most },
        }

        pub fn $name(limit: $limit) -> Side
            ensures { result ≤ $most }
        {
            limit.size
        }
    };
}

/// Stands above the call of the macro, and is no comment of what it writes.
limited!(at_most_ten, Ten, 10);

/// Prints the length.
#[unconfined]
pub fn print_length(length: Side) {
    println!("{}", length);
}

fn clear(sides: &mut [Side]) {}

unsafe extern "C" {
    safe fn getpid() -> i32;
    pub fn printf(format: *const u8, ...) -> i32;
}
`,
    dependencyNames: [],
  }),
  {
    draw: `/// No other package can call it.
pub fn draw() {}

fn main() {
    draw()
}
`,
  },
);

// Reads the manifest and the sources of a package that stands as files.
export const loadPackageFolder = async (folderPath: string): Promise<SamplePackage> =>
{
  const manifestText = await readFile(join(folderPath, MANIFEST_FILE_NAME), 'utf8');
  const files: Record<string, string> = {};

  for (const source of await loadPackageSources(folderPath))
  {
    files[source.path] = await readFile(join(folderPath, source.path), 'utf8');
  }

  return { manifest: projectManifestSchema.parse(parseJsonText(manifestText)), files: files };
};

// Writes each package into a folder of its own below the one given; the last package is the root of the project.
export const writeSampleProject = async (folderPath: string, samplePackages: SamplePackage[]): Promise<ProofProject> =>
{
  const sources: ProofCrateSource[] = [];

  for (const samplePackage of samplePackages)
  {
    const packageFolderPath = join(folderPath, samplePackage.manifest.name);

    // Also for a package without files.
    await mkdir(packageFolderPath, { recursive: true });
    await writeFolderFiles(packageFolderPath, samplePackage.files);

    sources.push({ manifest: samplePackage.manifest, folderPath: packageFolderPath, rules: projectRules });
  }

  const root = sources.at(-1);

  if (root === undefined)
  {
    throw new Error('A sample project holds no package.');
  }

  const result = await loadProofProject({ root: root, dependencies: sources.slice(0, -1) });

  if (result.kind !== 'built')
  {
    throw new Error(`A sample project ends in the fault ${result.kind}.`);
  }

  return result.project;
};
