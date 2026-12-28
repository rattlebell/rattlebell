import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  ContractClause,
  ContractsOutcome,
  ContractType,
  CrateAnswer,
  FunctionContract,
  FunctionCounts,
  InstalledProofToolchain,
  ProofOutcome,
  ProofRun,
  SourceError,
  SourcesRejected,
  TestAnswer,
  TestAnswerTarget,
  TestFailure,
  TestOutcome,
  TestRun,
  TestTarget,
} from '../proof-system.ts';
import type { ProgramIntegrities, RecordedTool, RecordedVersion } from './recorded-runs.fixtures.ts';
import type { SamplePackage } from './sample-packages.fixtures.ts';

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { SPEC_BUILD_ARCHIVE, SPEC_PROOF_KIT_ARCHIVE } from '@rattlebell/contract/listed-toolchains.fixtures';
import { programNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { canCompilerRunTests, cargoRattleIdentity, createCargoRattle } from '../cargo-rattle.ts';
import { loadPackageTestFiles } from '../package-tests.ts';
import { getRootCrate } from '../proof-project.ts';
import { getToolFolders, writeToolProject } from './project-folder.ts';
import { recordedCompilerIntegrities, recordedVersions } from './recorded-runs.fixtures.ts';
import {
  addPrograms,
  appName,
  appPackage,
  appWithTestsPackage,
  buildAppPackage,
  buildGreetingPackage,
  buildShoutPackage,
  buildShoutPackageWith,
  buildShoutPackageWithTestFile,
  greetingAllocatorPackage,
  greetingBazelFilePackage,
  greetingLenderPackage,
  greetingName,
  greetingPackage,
  greetingTextPackage,
  greetingWithoutTextPackage,
  greetingWithTestsPackage,
  libraryNamedAppPackage,
  shapesName,
  shapesPackage,
  shoutName,
  shoutPackage,
  shoutWithLeftOutFilesPackage,
  shoutWithProgramsPackage,
  shoutWithTestsPackage,
  writeSampleProject,
} from './sample-packages.fixtures.ts';
import { EXAMPLE_CRATE_NAME_TAKEN_REASON } from './test-report.ts';
import { buildProofToolProject, buildTestToolProject } from './tool-project.ts';

export type SampleOutcome = ProofOutcome | BuildOutcome | TestOutcome | ContractsOutcome;

type TestChoice = Pick<TestRun, 'target' | 'nameFilter' | 'includesIgnored'>;

const everyTestChoice: TestChoice = { target: null, nameFilter: null, includesIgnored: false };

// What the answer of a run names and the sample cannot know.
type SampleRunFacts = {
  workFolderPath: string;
  programIntegrities: ProgramIntegrities;
  // Of the project in the layout of the other command, a test for a proof and a proof for a test, since the two answer
  // the same one.
  proofInputDigest: Integrity;
};

// One run of the adapter with the answer it gives. The spec of the adapter replays what the tool wrote for it, and the
// conformance spec runs it against a release.
export type SampleRun = {
  // Completes a sentence that starts with it, such as "accepts each crate of a library".
  title: string;
  recordingName: string;
  // The root last.
  packages: SamplePackage[];
  method: 'proveProject' | 'buildProject' | 'testProject' | 'loadContracts';
  // Of buildProject alone; development when left out.
  buildMode?: BuildMode;
  // Of testProject alone; every test when left out.
  testChoice?: TestChoice;
  timeoutSeconds: number;
  buildExpected: (facts: SampleRunFacts) => BellResult<SampleOutcome>;
};

// Whether the tool of the release has the command of the sample.
export const isSampleRunOfVersion = (sampleRun: SampleRun, version: RecordedVersion): boolean =>
{
  return sampleRun.method !== 'testProject' || canCompilerRunTests(versionSchema.parse(version));
};

const RUN_TIMEOUT_SECONDS = 300;

const buildProofSample = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  // One per package, in their order.
  answers: CheckAnswer[];
  // The names of the programs of the root, each with that of its crate; none when left out.
  crateNamesByProgram?: Record<string, string>;
  // RUN_TIMEOUT_SECONDS when left out.
  timeoutSeconds?: number;
}): SampleRun =>
{
  const crates = params.answers.map((answer, index): CrateAnswer =>
  {
    const samplePackage = params.packages[index];

    if (samplePackage === undefined)
    {
      throw new Error(`The sample ${params.recordingName} holds more answers than packages.`);
    }

    return { name: samplePackage.manifest.name, version: samplePackage.manifest.version, answer: answer };
  });

  return {
    title: params.title,
    recordingName: params.recordingName,
    packages: params.packages,
    method: 'proveProject',
    timeoutSeconds: params.timeoutSeconds ?? RUN_TIMEOUT_SECONDS,
    buildExpected: ({ workFolderPath, programIntegrities, proofInputDigest }) =>
    {
      const programs = Object.entries(params.crateNamesByProgram ?? {}).map(([name, crateName]) =>
      {
        const integrity = programIntegrities[crateName];

        if (integrity === undefined)
        {
          throw new Error(`The run of the sample ${params.recordingName} proved no program ${crateName}.`);
        }

        return {
          name: programNameSchema.parse(name),
          filePath: join(workFolderPath, 'target', 'prove', 'bin', crateName),
          integrity: integrity,
        };
      });

      return { success: true, value: { crates: crates, programs: programs, proofInputDigest: proofInputDigest } };
    },
  };
};

// Its answer names paths below the work folder.
type SampleFunctionCounts = Pick<FunctionCounts, 'contractWithoutProof' | 'withoutContract'>;

const buildFunctionCounts = (counts: SampleFunctionCounts): FunctionCounts =>
{
  return {
    total: counts.contractWithoutProof + counts.withoutContract,
    proved: 0,
    contractWithoutProof: counts.contractWithoutProof,
    withoutContract: counts.withoutContract,
    foreign: 0,
  };
};

const buildLibraryBuilt = (counts: SampleFunctionCounts): { success: true; value: BuildOutcome; } =>
{
  return { success: true, value: { kind: 'built', programs: [], functionCounts: buildFunctionCounts(counts) } };
};

// What a build of each mode changes: the folder the tool writes its programs into, and the names of its samples.
type BuildModeChange = {
  mode: BuildMode;
  programFolderName: string;
  recordingPrefix: string;
  titleSuffix: string;
};

const buildModeChanges: BuildModeChange[] = [
  { mode: 'development', programFolderName: 'debug', recordingPrefix: '', titleSuffix: '' },
  { mode: 'release', programFolderName: 'release', recordingPrefix: 'release-', titleSuffix: ', for release' },
];

const buildBuiltSamples = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  // The names of its programs, each with that of its crate.
  crateNamesByProgram: Record<string, string>;
  functions: SampleFunctionCounts;
}): SampleRun[] =>
{
  return buildModeChanges.map((change): SampleRun =>
  {
    return {
      title: `${params.title}${change.titleSuffix}`,
      recordingName: `${change.recordingPrefix}${params.recordingName}`,
      packages: params.packages,
      method: 'buildProject',
      buildMode: change.mode,
      timeoutSeconds: RUN_TIMEOUT_SECONDS,
      buildExpected: ({ workFolderPath }) =>
      {
        const programFolderPath = join(workFolderPath, 'target', change.programFolderName);
        const programs = Object.entries(params.crateNamesByProgram).map(([name, crateName]) =>
        {
          return { name: programNameSchema.parse(name), filePath: join(programFolderPath, crateName) };
        });

        return {
          success: true,
          value: { kind: 'built', programs: programs, functionCounts: buildFunctionCounts(params.functions) },
        };
      },
    };
  });
};

const buildProjectSample = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  method: 'buildProject' | 'loadContracts';
  buildMode?: BuildMode;
  expected: BellResult<BuildOutcome | ContractsOutcome>;
}): SampleRun =>
{
  const sample: SampleRun = {
    title: params.title,
    recordingName: params.recordingName,
    packages: params.packages,
    method: params.method,
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () => params.expected,
  };

  if (params.buildMode !== undefined)
  {
    sample.buildMode = params.buildMode;
  }

  return sample;
};

const buildSourcesRejected = (error: SourceError): BellResult<SourcesRejected> =>
{
  return { success: true, value: { kind: 'sources-rejected', errors: [error] } };
};

const buildProvedAnswer = (assumedFunctionNames: string[]): CheckAnswer =>
{
  return {
    state: 'accepted',
    cause: { kind: 'proved', assumed: { functionNames: assumedFunctionNames, isComplete: true } },
  };
};

const undecidedInRefusedRun: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };

const buildDependencyRefusedAnswer = (dependency: SamplePackage): CheckAnswer =>
{
  return {
    state: 'refused',
    cause: { kind: 'dependency-refused', name: dependency.manifest.name, version: dependency.manifest.version },
  };
};

const buildDependencyUncheckableAnswer = (dependency: SamplePackage): CheckAnswer =>
{
  return {
    state: 'uncheckable',
    cause: { kind: 'dependency-uncheckable', name: dependency.manifest.name, version: dependency.manifest.version },
  };
};

const allocatorUnsupportedAnswer: CheckAnswer = {
  state: 'uncheckable',
  cause: { kind: 'setting-unsupported', settings: ['global-allocator'] },
};

const proofRuns: SampleRun[] = [
  buildProofSample({
    title: 'accepts each crate of a library, which it proves below a program of its own',
    recordingName: 'library-proved',
    packages: [greetingPackage, shoutPackage],
    answers: [buildProvedAnswer([]), buildProvedAnswer([])],
  }),
  buildProofSample({
    title: 'accepts a library whose package holds files the tool never gets',
    // The tool gets the bytes of that run.
    recordingName: 'library-proved',
    packages: [greetingPackage, shoutWithLeftOutFilesPackage],
    answers: [buildProvedAnswer([]), buildProvedAnswer([])],
  }),
  buildProofSample({
    title: 'accepts a program with each crate below it',
    recordingName: 'program-proved',
    packages: [greetingPackage, shoutPackage, appPackage],
    answers: [buildProvedAnswer([]), buildProvedAnswer([]), buildProvedAnswer([])],
    crateNamesByProgram: { app: 'acme__app' },
  }),
  buildProofSample({
    title: 'accepts a library with every program beside it, and puts no program of its own above them',
    recordingName: 'library-programs-proved',
    packages: [greetingPackage, shoutWithProgramsPackage],
    answers: [buildProvedAnswer([]), buildProvedAnswer([])],
    crateNamesByProgram: { 2048: 'program', serve: 'serve' },
  }),
  buildProofSample({
    title: 'accepts a program with another one beside it, which uses the dependency of the package',
    recordingName: 'program-programs-proved',
    packages: [
      greetingPackage,
      shoutPackage,
      addPrograms(appPackage, {
        serve: `use acme__shout::shout_volume;

fn main() -> u8 {
    shout_volume() + 1
}
`,
      }),
    ],
    answers: [buildProvedAnswer([]), buildProvedAnswer([]), buildProvedAnswer([])],
    crateNamesByProgram: { app: 'acme__app', serve: 'serve' },
  }),
  buildProofSample({
    title: 'refuses a library for an open goal of a program beside it, at its place in the package',
    recordingName: 'library-program-refused',
    packages: [
      greetingPackage,
      addPrograms(shoutWithProgramsPackage, {
        serve: `use acme__shout::shout_volume;

fn serve_volume() -> u8
    ensures { result ≡ 11 }
{
    shout_volume()
}

fn main() -> u8 {
    serve_volume()
}
`,
      }),
    ],
    answers: [
      undecidedInRefusedRun,
      {
        state: 'refused',
        cause: {
          kind: 'goals-unproved',
          goals: [{
            place: { path: 'bins/serve/src/main.rt', line: 6, column: 5 },
            functionName: 'serve_volume',
            message: 'returns : ⟦result ≡ 11⟧ where result = shout_volume.result',
          }],
          goalCount: 1,
        },
      },
    ],
  }),
  buildProofSample({
    title: 'answers that it cannot check a library for a program beside it that calls a foreign function',
    recordingName: 'library-program-foreign-call',
    packages: [
      greetingPackage,
      addPrograms(shoutPackage, {
        serve: `unsafe extern "C" {
    safe fn getpid() -> i32;
}

fn main() {
    let _ = getpid();
}
`,
      }),
    ],
    answers: [
      undecidedInRefusedRun,
      { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['serve::getpid'] } },
    ],
  }),
  buildProofSample({
    title: 'names a foreign function a crate declares and nothing calls as assumed, for that crate alone',
    recordingName: 'foreign-function-declared',
    packages: [greetingPackage, buildShoutPackageWith('unsafe extern "C" {\n    pub fn getpid() -> i32;\n}\n')],
    answers: [buildProvedAnswer([]), buildProvedAnswer(['acme__shout::getpid'])],
  }),
  buildProofSample({
    title: 'refuses a crate with an open goal, and the crates above it for that crate',
    recordingName: 'dependency-refused',
    packages: [
      buildGreetingPackage(`pub fn greeting_volume() -> u8
    ensures { result ≡ 2 }
{
    1
}
`),
      shoutPackage,
      appPackage,
    ],
    answers: [
      {
        state: 'refused',
        cause: {
          kind: 'goals-unproved',
          goals: [{
            place: { path: 'src/lib.rt', line: 4, column: 5 },
            functionName: 'greeting_volume',
            message: 'returns : ⟦result ≡ 2⟧ where result = 1',
          }],
          goalCount: 1,
        },
      },
      buildDependencyRefusedAnswer(greetingPackage),
      buildDependencyRefusedAnswer(greetingPackage),
    ],
  }),
  buildProofSample({
    title: 'refuses a crate the compiler rejects, and leaves the crate below it undecided',
    recordingName: 'source-rejected',
    packages: [
      greetingPackage,
      buildShoutPackage(`use acme__greeting::greeting_volume;

pub fn shout_volume() -> u8 {
    greeting_volume() * missing
}
`),
    ],
    answers: [
      undecidedInRefusedRun,
      {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: 'nothing named `missing` is in scope',
          place: { path: 'src/lib.rt', line: 4, column: 25 },
        },
      },
    ],
  }),
  buildProofSample({
    title: 'answers that it cannot check a library with an allocator of its own',
    recordingName: 'library-allocator-unsupported',
    packages: [greetingAllocatorPackage],
    answers: [allocatorUnsupportedAnswer],
  }),
  buildProofSample({
    title: 'answers that it cannot check a library with an allocator of its own, nor the library above it',
    recordingName: 'dependency-allocator-unsupported',
    packages: [greetingAllocatorPackage, shoutPackage],
    answers: [allocatorUnsupportedAnswer, buildDependencyUncheckableAnswer(greetingAllocatorPackage)],
  }),
  buildProofSample({
    title: 'refuses a program above a library with an allocator of its own, which it cannot link',
    recordingName: 'program-allocator-refused',
    packages: [greetingAllocatorPackage, shoutPackage, appPackage],
    answers: [
      undecidedInRefusedRun,
      undecidedInRefusedRun,
      {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: '`acme__greeting` and `acme__app` both define `global::extern-Held`',
          place: null,
        },
      },
    ],
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate that includes a file beside its code',
    recordingName: 'included-text-unseen',
    packages: [greetingTextPackage],
    answers: [{ state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['include'] } }],
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate that includes a file of Bazel, which its package holds',
    recordingName: 'included-bazel-file-unseen',
    packages: [greetingBazelFilePackage],
    answers: [{ state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['include'] } }],
  }),
  buildProofSample({
    title: 'refuses a crate that includes a file its package lacks',
    recordingName: 'included-text-missing',
    packages: [greetingWithoutTextPackage],
    answers: [{
      state: 'refused',
      cause: {
        kind: 'source-rejected',
        message:
          "`include_str!` needs a UTF-8 file, and `include_bytes!` any file, inside the folder of the crate's root; neither can get its path from a macro",
        place: { path: 'src/lib.rt', line: 2, column: 5 },
      },
    }],
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate with code the proofs do not support yet',
    recordingName: 'language-feature-unsupported',
    packages: [greetingLenderPackage, shoutPackage],
    answers: [
      { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['language-feature'] } },
      buildDependencyUncheckableAnswer(greetingLenderPackage),
    ],
  }),
  buildProofSample({
    title: 'refuses a program without a main function',
    recordingName: 'main-missing',
    packages: [greetingPackage, shoutPackage, buildAppPackage('fn helper() {}\n')],
    answers: [
      undecidedInRefusedRun,
      undecidedInRefusedRun,
      {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message: "in `Program`: `Rattle.acme__app.contracts` doesn't export `main-claim`",
          place: null,
        },
      },
    ],
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate that calls a foreign function',
    recordingName: 'foreign-function-called',
    packages: [
      greetingPackage,
      buildShoutPackageWith(`unsafe extern "C" {
    safe fn getpid() -> i32;
}

pub fn process_id() -> i32 {
    getpid()
}
`),
      appPackage,
    ],
    answers: [
      undecidedInRefusedRun,
      { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['acme__shout::getpid'] } },
      buildDependencyUncheckableAnswer(shoutPackage),
    ],
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate that calls an unsafe foreign function',
    recordingName: 'foreign-function-unsafe',
    packages: [
      greetingPackage,
      buildShoutPackageWith(`unsafe extern "C" {
    fn getpid() -> i32;
}

pub fn process_id() -> i32 {
    unsafe { getpid() }
}
`),
    ],
    answers: [
      undecidedInRefusedRun,
      { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['acme__shout::getpid'] } },
    ],
  }),
  buildProofSample({
    title: 'leaves each crate undecided where the proof does not end in time',
    recordingName: 'proof-timed-out',
    packages: [greetingPackage, shoutPackage],
    answers: [
      { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 2 } },
      { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 2 } },
    ],
    timeoutSeconds: 2,
  }),
];

const MISSING_MAIN_MESSAGE = "`acme__app::main` must be defined in the crate's root, with no parameters and no `async`";

const buildRuns: SampleRun[] = [
  ...buildBuiltSamples({
    title: 'builds a program and answers the path of its executable',
    recordingName: 'program-built',
    packages: [greetingPackage, shoutPackage, appPackage],
    crateNamesByProgram: { app: 'acme__app' },
    functions: { contractWithoutProof: 2, withoutContract: 1 },
  }),
  ...buildBuiltSamples({
    title: 'builds a library with every program beside it',
    recordingName: 'library-programs-built',
    packages: [greetingPackage, shoutWithProgramsPackage],
    crateNamesByProgram: { 2048: 'program', serve: 'serve' },
    functions: { contractWithoutProof: 2, withoutContract: 2 },
  }),
  buildProjectSample({
    title: 'rejects the build of a library for an error of a program beside it, at its place in the package',
    recordingName: 'build-library-program-rejected',
    packages: [greetingPackage, addPrograms(shoutPackage, { serve: 'fn main() -> u8 {\n    missing()\n}\n' })],
    method: 'buildProject',
    expected: buildSourcesRejected({
      crateName: shoutName,
      message: 'nothing named `missing` is in scope',
      place: { path: 'bins/serve/src/main.rt', line: 2, column: 5 },
    }),
  }),
  buildProjectSample({
    title: 'builds a library, which has no executable',
    recordingName: 'library-built',
    packages: [greetingPackage, shoutPackage],
    method: 'buildProject',
    expected: buildLibraryBuilt({ contractWithoutProof: 2, withoutContract: 0 }),
  }),
  buildProjectSample({
    title: 'builds a crate that includes a file beside its code',
    recordingName: 'included-text-built',
    packages: [greetingTextPackage],
    method: 'buildProject',
    expected: buildLibraryBuilt({ contractWithoutProof: 0, withoutContract: 1 }),
  }),
  buildProjectSample({
    title: 'builds a crate that includes a file of Bazel',
    recordingName: 'included-bazel-file-built',
    packages: [greetingBazelFilePackage],
    method: 'buildProject',
    expected: buildLibraryBuilt({ contractWithoutProof: 0, withoutContract: 1 }),
  }),
  buildProjectSample({
    title: 'names the errors of a build the compiler rejects',
    recordingName: 'build-rejected',
    packages: [
      greetingPackage,
      buildShoutPackage(`use acme__greeting::greeting_volume;

pub fn shout_volume() -> u8 {
    greeting_volume() * missing
}
`),
      appPackage,
    ],
    method: 'buildProject',
    expected: buildSourcesRejected({
      crateName: shoutName,
      message: 'nothing named `missing` is in scope',
      place: { path: 'src/lib.rt', line: 4, column: 25 },
    }),
  }),
  buildProjectSample({
    title: 'rejects the build of a program without a main function, which no check of its sources finds',
    recordingName: 'build-main-missing',
    packages: [greetingPackage, shoutPackage, buildAppPackage('fn helper() {}\n')],
    method: 'buildProject',
    expected: buildSourcesRejected({
      crateName: appName,
      message: MISSING_MAIN_MESSAGE,
      place: null,
    }),
  }),
  buildProjectSample({
    title: 'rejects the release build of a program without a main function in the words of the one for development',
    recordingName: 'release-build-main-missing',
    packages: [greetingPackage, shoutPackage, buildAppPackage('fn helper() {}\n')],
    method: 'buildProject',
    buildMode: 'release',
    expected: buildSourcesRejected({
      crateName: appName,
      message: MISSING_MAIN_MESSAGE,
      place: null,
    }),
  }),
  buildProjectSample({
    title: 'rejects the build of a program that calls a function no crate defines, which no check of its sources finds',
    recordingName: 'build-definition-missing',
    packages: [
      greetingPackage,
      buildShoutPackage(`unsafe extern "Rattle" {
    safe fn chosen_volume() -> u8;
}

pub fn shout_volume() -> u8 {
    chosen_volume()
}
`),
      appPackage,
    ],
    method: 'buildProject',
    expected: buildSourcesRejected({
      crateName: appName,
      message: 'no object defines `acme__shout::extern-chosen_volume`',
      place: null,
    }),
  }),
  buildProjectSample({
    title: 'builds a library with an allocator of its own',
    recordingName: 'library-allocator-built',
    packages: [greetingAllocatorPackage],
    method: 'buildProject',
    expected: buildLibraryBuilt({ contractWithoutProof: 1, withoutContract: 0 }),
  }),
  buildProjectSample({
    title: 'rejects the build of a program above a library with an allocator of its own, which it cannot link',
    recordingName: 'build-program-allocator-rejected',
    packages: [greetingAllocatorPackage, shoutPackage, appPackage],
    method: 'buildProject',
    expected: buildSourcesRejected({
      crateName: appName,
      message: 'two items have the id 0a7575dce5020cf0',
      place: null,
    }),
  }),
  buildProjectSample({
    title: 'rejects the release build of a program above a library with an allocator of its own, in other words too',
    recordingName: 'release-build-program-allocator-rejected',
    packages: [greetingAllocatorPackage, shoutPackage, appPackage],
    method: 'buildProject',
    buildMode: 'release',
    expected: buildSourcesRejected({
      crateName: appName,
      message: '`global::extern-allocate` is defined twice',
      place: null,
    }),
  }),
  buildProjectSample({
    title: 'fails where a program with foreign code finds no C compiler on the machine',
    recordingName: 'build-without-c-compiler',
    packages: [
      greetingPackage,
      shoutPackage,
      buildAppPackage(`unsafe extern "C" {
    safe fn getpid() -> i32;
}

fn main() {
    let _ = getpid();
}
`),
    ],
    method: 'buildProject',
    expected: {
      success: false,
      error: {
        code: 'build-failed',
        message:
          `cargo-rattle build failed for a cause outside the sources of the project: the program calls foreign code through \`getpid\`, so linking it needs a C compiler (\`cc\`, \`gcc\` or \`clang\`), and none is in PATH
help: install one (Debian and Ubuntu: \`apt install gcc\`; Fedora: \`dnf install gcc\`; Alpine: \`apk add gcc musl-dev\`) and build again`,
        fix: 'Fix the cause it names on this machine or in the toolchain, then run the same command again.',
      },
    },
  }),
];

const sideType: ContractType = { written: 'Side', resolved: 'u32' };

const positiveWidthClause: ContractClause = {
  keyword: 'ensures',
  name: 'positive',
  text: 'result ≥ 1',
  isAboutRawMemory: false,
  place: { path: 'src/lib.rt', line: 5, column: 9 },
};

const buildFunctionContract = (
  contract:
    & Pick<FunctionContract, 'crateName' | 'path' | 'place' | 'signature' | 'resultType'>
    & Partial<FunctionContract>,
): FunctionContract =>
{
  return {
    parameters: [],
    clauses: [],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isAssumed: false,
    isExported: true,
    ...contract,
  };
};

const shapesFunctions: FunctionContract[] = [
  buildFunctionContract({
    crateName: shapesName,
    path: 'acme__shapes::Shape::width',
    place: { path: 'src/lib.rt', line: 4, column: 5 },
    signature: 'fn width(&self) -> Side',
    parameters: [{ name: 'self', passing: 'shared', type: { written: null, resolved: '&Self' } }],
    resultType: sideType,
    clauses: [positiveWidthClause],
  }),
  buildFunctionContract({
    crateName: shapesName,
    path: 'acme__shapes::impl-Shape-for-Square::width',
    place: { path: 'src/lib.rt', line: 13, column: 5 },
    signature: 'fn width(&self) -> Side',
    parameters: [{ name: 'self', passing: 'shared', type: { written: null, resolved: '&acme__shapes::Square' } }],
    resultType: sideType,
    clauses: [positiveWidthClause],
  }),
  buildFunctionContract({
    crateName: shapesName,
    path: 'acme__shapes::half',
    place: { path: 'src/lib.rt', line: 18, column: 1 },
    signature: 'pub fn half(length: Side, (_, _): (bool, bool)) -> Side',
    parameters: [
      { name: 'length', passing: 'value', type: sideType },
      { name: null, passing: 'value', type: { written: '(bool, bool)', resolved: '(bool, bool)' } },
    ],
    resultType: sideType,
    clauses: [
      {
        keyword: 'requires',
        name: null,
        text: 'length ≤ 100',
        isAboutRawMemory: false,
        place: { path: 'src/lib.rt', line: 20, column: 5 },
      },
      {
        keyword: 'ensures',
        name: null,
        text: 'result ≤ length',
        isAboutRawMemory: false,
        place: { path: 'src/lib.rt', line: 21, column: 5 },
      },
    ],
    isTotal: true,
    isPanicFree: true,
  }),
  buildFunctionContract({
    crateName: shapesName,
    path: 'acme__shapes::clear',
    place: { path: 'src/lib.rt', line: 26, column: 1 },
    signature: 'fn clear(sides: &mut [Side])',
    parameters: [{ name: 'sides', passing: 'mutable', type: { written: '&mut [Side]', resolved: '&mut [u32]' } }],
    resultType: { written: null, resolved: '()' },
    isExported: false,
  }),
  buildFunctionContract({
    crateName: shapesName,
    path: 'acme__shapes::getpid',
    place: { path: 'src/lib.rt', line: 29, column: 5 },
    signature: 'safe fn getpid() -> i32',
    resultType: { written: 'i32', resolved: 'i32' },
    isAssumed: true,
    isExported: false,
  }),
];

const greetingMainFunctions: FunctionContract[] = [
  buildFunctionContract({
    crateName: greetingName,
    path: 'acme__greeting::greeting_volume',
    place: { path: 'src/lib.rt', line: 1, column: 1 },
    signature: 'pub fn greeting_volume() -> u8',
    resultType: { written: 'u8', resolved: 'u8' },
  }),
  buildFunctionContract({
    crateName: greetingName,
    path: 'acme__greeting::main',
    place: { path: 'src/lib.rt', line: 5, column: 1 },
    signature: 'fn main()',
    // The exit code, which the tool names for a main function that writes no type.
    resultType: { written: null, resolved: 'u8' },
    isExported: false,
  }),
];

const contractsRuns: SampleRun[] = [
  buildProjectSample({
    title: 'reads the contract of each function of the sources, in their order',
    recordingName: 'contracts-loaded',
    packages: [shapesPackage],
    method: 'loadContracts',
    expected: { success: true, value: { kind: 'loaded', functions: shapesFunctions } },
  }),
  buildProjectSample({
    title: 'reads no function the compiler writes into a crate with a main function',
    recordingName: 'contracts-of-main-loaded',
    packages: [
      buildGreetingPackage(`pub fn greeting_volume() -> u8 {
    1
}

fn main() {}
`),
    ],
    method: 'loadContracts',
    expected: { success: true, value: { kind: 'loaded', functions: greetingMainFunctions } },
  }),
  buildProjectSample({
    title: 'names the errors of sources whose contracts the compiler cannot read',
    recordingName: 'contracts-rejected',
    packages: [
      buildGreetingPackage(`pub fn greeting_volume() -> Missing {
    1
}
`),
      shoutPackage,
    ],
    method: 'loadContracts',
    expected: buildSourcesRejected({
      crateName: greetingName,
      message: 'nothing named `Missing` is in scope',
      place: { path: 'src/lib.rt', line: 1, column: 29 },
    }),
  }),
];

const buildTestSample = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  testChoice?: TestChoice;
  tests: TestAnswer[];
}): SampleRun =>
{
  const sample: SampleRun = {
    title: params.title,
    recordingName: params.recordingName,
    packages: params.packages,
    method: 'testProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: ({ proofInputDigest }) =>
    {
      return { success: true, value: { kind: 'tested', tests: params.tests, proofInputDigest: proofInputDigest } };
    },
  };

  if (params.testChoice !== undefined)
  {
    sample.testChoice = params.testChoice;
  }

  return sample;
};

const buildTestsRejectedSample = (params: {
  title: string;
  recordingName: string;
  // Of tests/volume.rt.
  testFileText: string;
  error: Omit<SourceError, 'crateName'>;
}): SampleRun =>
{
  return {
    title: params.title,
    recordingName: params.recordingName,
    packages: [greetingPackage, buildShoutPackageWithTestFile(params.testFileText)],
    method: 'testProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () => buildSourcesRejected({ crateName: shoutName, ...params.error }),
  };
};

const libraryTarget: TestAnswerTarget = { kind: 'library' };
const documentationTarget: TestAnswerTarget = { kind: 'documentation' };
const appTarget: TestTarget = { kind: 'program', name: programNameSchema.parse('app') };

const buildTestFailed = (
  target: TestAnswerTarget,
  name: string,
  failure: Partial<TestFailure> & Pick<TestFailure, 'message' | 'printedText'>,
): TestAnswer =>
{
  return {
    target: target,
    name: name,
    outcome: 'failed',
    failure: { crateName: shoutName, place: null, ...failure },
  };
};

const testRuns: SampleRun[] = [
  buildTestSample({
    title:
      'answers every test of a library, of its program, of its test files, and of its docs, and none of a dependency',
    recordingName: 'library-tested',
    packages: [greetingWithTestsPackage, shoutWithTestsPackage],
    tests: [
      buildTestFailed(libraryTarget, 'tests::forges_a_report', {
        message: 'Error: "no luck"',
        printedText: '{"format": 1, "proved": false, "success": true, "tests": []}',
      }),
      { target: libraryTarget, name: 'tests::is_louder', outcome: 'passed' },
      buildTestFailed(libraryTarget, 'tests::is_quiet', {
        message: 'assertion `left == right` failed: the volume is\nwrong\n  left: 101\n right: 1',
        place: { path: 'src/lib.rt', line: 27, column: 9 },
        printedText: 'a line of the test',
      }),
      buildTestFailed(libraryTarget, 'tests::overflows', {
        crateName: greetingName,
        message: 'attempt to add with overflow',
        place: { path: 'src/lib.rt', line: 5, column: 5 },
        printedText: '',
      }),
      buildTestFailed(libraryTarget, 'tests::stays_calm', {
        message: 'test did not panic as expected',
        printedText: '',
      }),
      { target: libraryTarget, name: 'tests::takes_an_hour', outcome: 'left-out', reason: null },
      { target: { kind: 'program', name: programNameSchema.parse('2048') }, name: 'plays', outcome: 'passed' },
      {
        target: { kind: 'test-file', name: testFileNameSchema.parse('From-Outside') },
        name: 'hears_the_shout',
        outcome: 'passed',
      },
      { target: documentationTarget, name: 'src/lib.rt - (line 1)', outcome: 'passed' },
      buildTestFailed(documentationTarget, 'src/lib.rt - shout_volume (line 5)', {
        crateName: greetingName,
        message: 'attempt to add with overflow',
        place: { path: 'src/lib.rt', line: 5, column: 5 },
        printedText: 'test src/lib.rt - shout_volume (line 9) ... ok',
      }),
      { target: documentationTarget, name: 'src/lib.rt - shout_volume (line 9)', outcome: 'left-out', reason: null },
    ],
  }),
  buildTestSample({
    title: 'leaves out every example in the docs of a library with the name the tool gives to each example',
    recordingName: 'library-named-app-tested',
    packages: [libraryNamedAppPackage],
    tests: [
      { target: libraryTarget, name: 'halves', outcome: 'passed' },
      {
        target: documentationTarget,
        name: 'src/lib.rt - halve (line 1)',
        outcome: 'left-out',
        reason: EXAMPLE_CRATE_NAME_TAKEN_REASON,
      },
      {
        target: documentationTarget,
        name: 'src/lib.rt - halve (line 4)',
        outcome: 'left-out',
        reason: EXAMPLE_CRATE_NAME_TAKEN_REASON,
      },
      { target: documentationTarget, name: 'src/lib.rt - halve (line 7)', outcome: 'left-out', reason: null },
    ],
  }),
  buildTestSample({
    title: 'leaves out an example of such a library that should not compile, where the run holds no other',
    recordingName: 'library-named-app-example-tested',
    packages: [libraryNamedAppPackage],
    testChoice: { target: null, nameFilter: '(line 4)', includesIgnored: false },
    tests: [
      {
        target: documentationTarget,
        name: 'src/lib.rt - halve (line 4)',
        outcome: 'left-out',
        reason: EXAMPLE_CRATE_NAME_TAKEN_REASON,
      },
    ],
  }),
  buildTestSample({
    title: 'runs the tests of a program whose name holds a text, the ignored ones with them',
    recordingName: 'program-target-tested',
    packages: [greetingPackage, shoutPackage, appWithTestsPackage],
    testChoice: { target: appTarget, nameFilter: 'start', includesIgnored: true },
    tests: [
      { target: appTarget, name: 'starts', outcome: 'passed' },
      buildTestFailed(appTarget, 'starts_late', {
        crateName: appName,
        message: 'it says no more',
        place: { path: 'src/main.rt', line: 9, column: 5 },
        printedText: "thread 'starts_late' panicked at src/main.rt:9:5:\n\n",
      }),
    ],
  }),
  buildTestSample({
    title: 'answers no test for a library without one',
    recordingName: 'library-without-tests',
    packages: [greetingPackage, shoutPackage],
    tests: [],
  }),
  buildTestsRejectedSample({
    title: 'rejects the tests for an error in a test file, at its place in the package',
    recordingName: 'test-file-rejected',
    testFileText: '#[test]\nfn is_loud() {\n    missing();\n}\n',
    error: {
      message: 'nothing named `missing` is in scope',
      place: { path: 'tests/volume.rt', line: 3, column: 5 },
    },
  }),
  buildTestsRejectedSample({
    title: 'rejects the tests for an error the compiler prints with its code',
    recordingName: 'test-file-moved-value-rejected',
    testFileText:
      '#[test]\nfn is_loud() {\n    let volume = String::from("loud");\n    drop(volume);\n    drop(volume);\n}\n',
    error: {
      message: 'this value may have been moved',
      place: { path: 'tests/volume.rt', line: 5, column: 5 },
    },
  }),
  buildTestsRejectedSample({
    title: 'rejects the tests for a module a test file names and the package lacks',
    recordingName: 'test-file-module-missing',
    testFileText: 'mod volumes;\n\n#[test]\nfn is_loud() {}\n',
    error: { message: "can't read tests/volumes.rt: No such file or directory (os error 2)", place: null },
  }),
  buildTestsRejectedSample({
    title: 'rejects the tests for a test file with a main function and no test',
    recordingName: 'test-file-harness-refused',
    testFileText: 'fn main() {}\n',
    error: {
      message:
        "tests/volume.rt has a `fn main` and no `#[test]`: a test program with a harness of its own (Cargo's `harness = false`) is not supported. Put the checks in a `#[test]` function",
      place: null,
    },
  }),
];

export const sampleRuns: SampleRun[] = [...proofRuns, ...buildRuns, ...testRuns, ...contractsRuns];

// The folder of a release as the adapter looks at it, which is its proof kit alone.
export const createReleaseFolder = async (): Promise<string> =>
{
  const releaseFolderPath = await createTemporaryFolder();

  await mkdir(join(releaseFolderPath, 'prove'));

  return releaseFolderPath;
};

export const buildSampleToolchain = (
  releaseFolderPath: string,
  version = recordedVersions[0],
): InstalledProofToolchain =>
{
  return {
    compiler: buildSpecFoundationCompiler(version),
    integrities: {
      compilerIntegrity: recordedCompilerIntegrities[version],
      buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
      proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
    },
    folderPath: releaseFolderPath,
  };
};

// Writes the packages into a new folder, with a work folder beside them that nothing created yet. The run serves every
// method of the adapter.
export const createSampleRun = async (params: {
  packages: SamplePackage[];
  toolchain: InstalledProofToolchain;
  buildMode: BuildMode;
  testChoice?: TestChoice;
  timeoutSeconds: number;
}): Promise<ProofRun & BuildRun & TestRun> =>
{
  const folderPath = await createTemporaryFolder();
  const project = await writeSampleProject(join(folderPath, 'packages'), params.packages);

  return {
    project: project,
    toolchain: params.toolchain,
    workFolderPath: join(folderPath, 'work'),
    mode: params.buildMode,
    testFiles: await loadPackageTestFiles(getRootCrate(project).folderPath),
    ...(params.testChoice ?? everyTestChoice),
    timeoutSeconds: params.timeoutSeconds,
    reportLine: () =>
    {
      // A case that reads what the tool writes for a person hands in its own.
    },
  };
};

const computeDigestInOtherLayout = async (run: TestRun, method: SampleRun['method']): Promise<Integrity> =>
{
  const written = await writeToolProject({
    toolProject: method === 'testProject'
      ? buildProofToolProject(run.project)
      : buildTestToolProject(run.project, run.testFiles),
    folders: getToolFolders(await createTemporaryFolder()),
    basis: { compilerIntegrity: run.toolchain.integrities.compilerIntegrity, proofSystem: cargoRattleIdentity },
  });

  if (!written.success)
  {
    throw new Error(`The other layout of the project could not be written: ${written.error.message}`);
  }

  return written.value.proofInputDigest;
};

export type SampleRunResult = {
  result: BellResult<SampleOutcome>;
  expected: BellResult<SampleOutcome>;
};

export const runSample = async (params: {
  sampleRun: SampleRun;
  toolchain: InstalledProofToolchain;
  pythonPath: string;
  tool: RecordedTool;
}): Promise<SampleRunResult> =>
{
  const run = await createSampleRun({
    packages: params.sampleRun.packages,
    toolchain: params.toolchain,
    buildMode: params.sampleRun.buildMode ?? 'development',
    testChoice: params.sampleRun.testChoice ?? everyTestChoice,
    timeoutSeconds: params.sampleRun.timeoutSeconds,
  });
  const cargoRattle = createCargoRattle(() => ({
    pythonPath: params.pythonPath,
    // No program stands there, so no run rests on one of the machine, such as a C compiler.
    pathVariable: join(run.workFolderPath, 'no-programs'),
    startTool: params.tool.startTool,
  }));
  const result = await cargoRattle[params.sampleRun.method](run);

  return {
    result: result,
    expected: params.sampleRun.buildExpected({
      workFolderPath: run.workFolderPath,
      // The tool names the programs it proved once it ran.
      programIntegrities: params.tool.getProgramIntegrities(),
      proofInputDigest: await computeDigestInOtherLayout(run, params.sampleRun.method),
    }),
  };
};
