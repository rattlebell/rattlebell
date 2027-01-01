import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  CrateAnswer,
  CrateFunction,
  DetailedAnswer,
  FunctionCounts,
  InstalledProofToolchain,
  ListedTest,
  ProofFinding,
  ProofFindings,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  SourceError,
  TestAnswer,
  TestAnswerTarget,
  TestFailure,
  TestRun,
  TestTarget,
} from '../proof-system.ts';
import type { ProgramIntegrities, RecordedTool, RecordedVersion } from './recorded-runs.fixtures.ts';
import type { SamplePackage } from './sample-packages.fixtures.ts';
import type { ContainerFolders } from './tool-places.ts';
import type { StartTool, ToolHost } from './tool-run.ts';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { SPEC_BUILD_ARCHIVE, SPEC_PROOF_KIT_ARCHIVE } from '@rattlebell/contract/listed-toolchains.fixtures';
import { internalCrateFolderNameSchema, programNameSchema, testFileNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import {
  canCompilerMeasureStrength,
  canCompilerRunTests,
  cargoRattleIdentity,
  createCargoRattle,
} from '../cargo-rattle.ts';
import { buildSpecCrateFunction } from '../crate-function.fixtures.ts';
import { loadPackageTestFiles } from '../package/tests.ts';
import { getRootCrate } from '../proof-project.ts';
import { buildSpecSourcesRejected } from '../rejected-sources.fixtures.ts';
import { buildSpecSourceFunction } from '../source-function.fixtures.ts';
import { writeToolProject } from './project-folder.ts';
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
  buildShoutPackageWithInternalCrates,
  buildShoutPackageWithTestFile,
  greetingAllocatorPackage,
  greetingBazelFilePackage,
  greetingDeprecatedPackage,
  greetingLenderPackage,
  greetingLintedPackage,
  greetingName,
  greetingPackage,
  greetingTextPackage,
  greetingWithInternalCratesPackage,
  greetingWithoutTextPackage,
  greetingWithTestsPackage,
  libraryNamedAppPackage,
  shapesPackage,
  shoutAcrossCratesPackage,
  shoutLintedPackage,
  shoutName,
  shoutPackage,
  shoutWithForeignInternalCrateProofsPackage,
  shoutWithInternalCratesPackage,
  shoutWithInternalCrateTestsPackage,
  shoutWithLeftOutFilesPackage,
  shoutWithProgramsPackage,
  shoutWithSharedInternalCratePackage,
  shoutWithTestsPackage,
  writeSampleProject,
} from './sample-packages.fixtures.ts';
import { EXAMPLE_CRATE_NAME_TAKEN_REASON } from './test-report.ts';
import { getToolFolders } from './tool-places.ts';
import { buildProofToolProject, buildTestToolProject } from './tool-project.ts';

// Those that run on a project, as a formatter does not.
type SampleMethod = Exclude<keyof ProofSystem, 'identity' | 'formatSources'>;

export type SampleOutcome = Extract<Awaited<ReturnType<ProofSystem[SampleMethod]>>, { success: true; }>['value'];

type TestChoice = Pick<TestRun, 'target' | 'nameFilter' | 'exact' | 'ignored' | 'list'>;

const everyTestChoice: TestChoice = { target: null, nameFilter: null, exact: false, ignored: 'exclude', list: false };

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
  method: SampleMethod;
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
  const compilerVersion = versionSchema.parse(version);

  if (sampleRun.method === 'measureStrength')
  {
    return canCompilerMeasureStrength(compilerVersion);
  }

  return sampleRun.method !== 'testProject' || canCompilerRunTests(compilerVersion);
};

export const RUN_TIMEOUT_SECONDS = 300;

// The findings of a refused crate whose answer names each of them.
const listAnsweredFindings = (crate: CrateAnswer): ProofFinding[] =>
{
  if (crate.answer.state !== 'refused')
  {
    return [];
  }

  const cause = crate.answer.cause;

  switch (cause.kind)
  {
    case 'goals-unproved':
      return cause.goals.map((goal) =>
      {
        return {
          crateName: crate.name,
          message: goal.message,
          place: goal.place,
          proofName: goal.functionName,
          isRefusal: true,
        };
      });
    case 'source-rejected':
      return [{
        crateName: crate.name,
        message: cause.message,
        place: cause.place,
        proofName: null,
        isRefusal: true,
      }];
    case 'dependency-refused':
      return [];
  }
};

// Of a run that ended at errors that refuse nothing.
const buildUndecidingFindings = (errors: SourceError[]): ProofFindings =>
{
  return {
    entries: errors.map((error) =>
    {
      return { ...error, proofName: null, isRefusal: false };
    }),
    isComplete: true,
  };
};

const buildProofSample = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  // proveProject when left out.
  method?: 'proveProject' | 'proveProjectInDetail';
  // One per package, in their order.
  answers: DetailedAnswer[];
  // Those the answers name when left out.
  findings?: ProofFindings;
  // The names of the programs of the root, each with that of its crate, which proveProject alone answers; none when left
  // out.
  crateNamesByProgram?: Record<string, string>;
  // RUN_TIMEOUT_SECONDS when left out.
  timeoutSeconds?: number;
}): SampleRun =>
{
  const method = params.method ?? 'proveProject';
  const crates = params.answers.map((answer, index): CrateAnswer<DetailedAnswer> =>
  {
    const samplePackage = params.packages[index];

    if (samplePackage === undefined)
    {
      throw new Error(`The sample ${params.recordingName} holds more answers than packages.`);
    }

    return { name: samplePackage.manifest.name, version: samplePackage.manifest.version, answer: answer };
  });
  const findings = params.findings ?? { entries: crates.flatMap(listAnsweredFindings), isComplete: true };

  return {
    title: params.title,
    recordingName: params.recordingName,
    packages: params.packages,
    method: method,
    timeoutSeconds: params.timeoutSeconds ?? RUN_TIMEOUT_SECONDS,
    buildExpected: ({ workFolderPath, programIntegrities, proofInputDigest }) =>
    {
      if (method === 'proveProjectInDetail')
      {
        return { success: true, value: { crates: crates, proofInputDigest: proofInputDigest } };
      }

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

      return { success: true, value: { crates, programs, findings, proofInputDigest, takenCrates: [] } };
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
  method: Exclude<SampleMethod, 'proveProject'>;
  buildMode?: BuildMode;
  expected: BellResult<Exclude<SampleOutcome, ProofOutcome>>;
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

const allocatorUnsupportedFindings = buildUndecidingFindings([{
  crateName: greetingName,
  message: '`acme__greeting` and `proof_root` both define `global::extern-Held`',
  place: null,
}]);

const INCLUDE_REFUSED_MESSAGE =
  "`include_str!` needs a UTF-8 file, and `include_bytes!` any file, inside the folder of the crate's root; neither can get its path from a macro";

const includeUnreadFindings = buildUndecidingFindings([{
  crateName: greetingName,
  message: INCLUDE_REFUSED_MESSAGE,
  place: { path: 'src/lib.rt', line: 2, column: 5 },
}]);

// It declares a foreign function that nothing calls.
export const shoutWithForeignFunctionPackage = buildShoutPackageWith(`unsafe extern "C" {
    pub fn getpid() -> i32;
}
`);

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
    title: 'says in detail what is known of each open goal of a program beside a library',
    recordingName: 'library-program-goals-detailed',
    method: 'proveProjectInDetail',
    packages: [
      greetingPackage,
      addPrograms(shoutPackage, {
        serve: `fn add_louder(volume: u8, step: u8) -> u8 {
    volume + step
}

fn count_steps(limit: u8) -> u8
    ensures { result ≡ limit }
{
    let mut step = 0;
    while step < limit {
        step += 1;
    }
    step
}

fn main() -> u8 {
    add_louder(1, count_steps(2))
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
          goals: [
            {
              place: { path: 'bins/serve/src/main.rt', line: 2, column: 5 },
              functionName: 'add_louder',
              message: 'overflow_add-result : (args.volume + args.step) < (2 ^ 8)',
              brokenBy: { values: [{ name: 'volume', value: '255' }, { name: 'step', value: '1' }], caveat: null },
              facts: [
                { name: 'this-call', text: 'ThisCall' },
                { name: 'args', text: '{ volume : ℕ; step : ℕ; }' },
                { name: 'ranges', text: '{ volume : args.volume < (2 ^ 8); step : args.step < (2 ^ 8); }' },
              ],
              givens: [],
              notes: [
                'change the statement, or bring in a hypothesis that rules out the values shown — `grind_qf`: the goal does not follow.',
                'Take `known.args.volume` = `255`, `known.args.step` = `1`: the hypotheses hold, and the goal fails, since `Prim.Native.Nat.◌<◌ (Prim.Native.Nat.◌+◌ known.args.volume known.args.step) (Prim.Native.Nat.◌^◌ 2 8)`',
                'does not hold',
              ],
              pastes: [{
                purpose: 'answer',
                destination: { kind: 'folder', path: 'bins/serve/proofs' },
                text: `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
from Rattle.serve.crate.needs use add_louder-overflow_add-result-goal
pub add_louder-overflow_add-result {𝓁} : add_louder-overflow_add-result-goal {𝓁}
-- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
add_louder-overflow_add-result known = grind_qf
`,
              }],
            },
            {
              place: { path: 'bins/serve/src/main.rt', line: 12, column: 5 },
              functionName: 'count_steps',
              message: 'returns : ⟦result ≡ limit⟧ where limit = args.limit, result = loop-step.step',
              brokenBy: { values: [{ name: 'limit', value: '0' }, { name: 'now.step', value: '1' }], caveat: null },
              facts: [
                { name: 'this-call', text: 'ThisCall' },
                { name: 'args', text: '{ limit : ℕ; }' },
                { name: 'ranges', text: '{ limit : args.limit < (2 ^ 8); }' },
                { name: 'loop-step', text: '{ step : ℕ; invariant : ⊤; }' },
                { name: 'ranges-loop-step', text: '{ step : loop-step.step < (2 ^ 8); }' },
                { name: 'loop-step-test', text: '{ is : args.limit ≤ loop-step.step; }' },
              ],
              givens: [{ name: 'loop-step', type: 'count_steps-loop-step → Type κ' }],
              notes: [
                'count_steps-loop-step is { this-call : ThisCall; args : { limit : ℕ; }; limit : ℕ; step : ℕ; step-initial : ℕ; }',
                "each loop's invariant is ⊤ until Invariants.antt gives these",
                'change the statement, or bring in a hypothesis that rules out the values shown — `grind_qf`: the goal does not follow.',
                'Take `known.args.limit` = `0`, `known.loop-step.step` = `1`: the hypotheses hold, and the goal fails, since `Rattle.serve.crate.contracts.count_steps-ensures-as-written {𝓁} record {} known.this-call known.args.limit known.loop-step.step`',
                'does not hold',
              ],
              pastes: [
                {
                  purpose: 'invariants',
                  destination: { kind: 'file', path: 'bins/serve/proofs/Invariants.antt' },
                  text: `from RattleGenerated.Prelude use ThisTarget
mod invariants ⦃this_target : ThisTarget⦄ where
from Rattle.serve.crate.given use count_steps-given
abbrev pub count_steps {𝓁} : count_steps-given {𝓁, _}
count_steps = record { loop-step = ..; }
`,
                },
                {
                  purpose: 'answer',
                  destination: { kind: 'folder', path: 'bins/serve/proofs' },
                  text: `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
from Rattle.serve.crate.needs use count_steps-returns-goal
pub count_steps-returns {𝓁} : count_steps-returns-goal {𝓁}
-- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
count_steps-returns known = grind_qf
`,
                },
              ],
            },
          ],
          goalCount: 2,
        },
      },
    ],
  }),
  buildProofSample({
    title: 'accepts a library with every internal crate, and those alone that a library below it uses',
    recordingName: 'internal-crates-proved',
    packages: [greetingWithInternalCratesPackage, shoutWithInternalCratesPackage],
    answers: [buildProvedAnswer([]), buildProvedAnswer([])],
  }),
  buildProofSample({
    title: 'accepts two programs above an internal crate that uses the library beside them',
    recordingName: 'internal-crate-shared-proved',
    packages: [greetingWithInternalCratesPackage, shoutWithSharedInternalCratePackage],
    answers: [buildProvedAnswer([]), buildProvedAnswer([])],
    crateNamesByProgram: { serve: 'serve', watch: 'watch' },
  }),
  buildProofSample({
    title: 'refuses a library for an open goal of an internal crate that nothing uses',
    recordingName: 'internal-crate-unused-refused',
    packages: [greetingWithInternalCratesPackage],
    answers: [{
      state: 'refused',
      cause: {
        kind: 'goals-unproved',
        goals: [{
          place: { path: 'crates/spare/src/lib.rt', line: 4, column: 5 },
          functionName: 'spare_volume',
          message: 'returns : ⟦result ≡ 2⟧ where result = 1',
        }],
        goalCount: 1,
      },
    }],
  }),
  buildProofSample({
    title: 'says in detail what is known of an open goal of an internal crate, and where its answer goes',
    recordingName: 'internal-crate-unused-refused',
    method: 'proveProjectInDetail',
    packages: [greetingWithInternalCratesPackage],
    answers: [{
      state: 'refused',
      cause: {
        kind: 'goals-unproved',
        goals: [{
          place: { path: 'crates/spare/src/lib.rt', line: 4, column: 5 },
          functionName: 'spare_volume',
          message: 'returns : ⟦result ≡ 2⟧ where result = 1',
          brokenBy: null,
          facts: [{ name: 'this-call', text: 'ThisCall' }],
          givens: [],
          notes: [
            'change the statement, or bring in a hypothesis that makes it hold — `grind_qf`: the goal does not follow.',
            'The hypotheses hold, and the goal fails, where it asks for `Rattle.acme__greeting___spare.contracts.spare_volume-ensures-as-written {𝓁} record {} known.this-call 1`',
          ],
          pastes: [{
            purpose: 'answer',
            destination: { kind: 'folder', path: 'crates/spare/proofs' },
            text: `from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where
from Rattle.acme__greeting___spare.crate.needs use spare_volume-returns-goal
pub spare_volume-returns {𝓁} : spare_volume-returns-goal {𝓁}
-- A tactic sees inside an \`unfoldable\` spec only with the line \`unfolding NAME\` here.
spare_volume-returns known = grind_qf
`,
          }],
        }],
        goalCount: 1,
      },
    }],
  }),
  buildProofSample({
    title: 'refuses a library whose proofs alone name an internal crate of a library below it',
    recordingName: 'internal-crate-of-dependency-refused',
    packages: [greetingWithInternalCratesPackage, shoutWithForeignInternalCrateProofsPackage],
    answers: [
      undecidedInRefusedRun,
      {
        state: 'refused',
        cause: {
          kind: 'source-rejected',
          message:
            "module `Rattle.acme__greeting___tone.specs`: not found: `Rattle.acme__greeting___tone.specs` is no child of the module that writes it and no module that a `use` line of it brings, and it is neither this library's name nor that of a library that it declares as a dependency",
          place: { path: 'proofs/Lib.antt', line: 1, column: 6 },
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
    findings: buildUndecidingFindings([{
      crateName: shoutName,
      message: "the program needs `serve::getpid`, which is foreign or which its crate's theorem leaves out",
      place: null,
    }]),
  }),
  buildProofSample({
    title: 'names a foreign function a crate declares and nothing calls as assumed, for that crate alone',
    recordingName: 'foreign-function-declared',
    packages: [greetingPackage, shoutWithForeignFunctionPackage],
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
    findings: allocatorUnsupportedFindings,
  }),
  buildProofSample({
    title: 'answers that it cannot check a library with an allocator of its own, nor the library above it',
    recordingName: 'dependency-allocator-unsupported',
    packages: [greetingAllocatorPackage, shoutPackage],
    answers: [allocatorUnsupportedAnswer, buildDependencyUncheckableAnswer(greetingAllocatorPackage)],
    findings: allocatorUnsupportedFindings,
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
    findings: includeUnreadFindings,
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate that includes a file of Bazel, which its package holds',
    recordingName: 'included-bazel-file-unseen',
    packages: [greetingBazelFilePackage],
    answers: [{ state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['include'] } }],
    findings: includeUnreadFindings,
  }),
  buildProofSample({
    title: 'refuses a crate that includes a file its package lacks',
    recordingName: 'included-text-missing',
    packages: [greetingWithoutTextPackage],
    answers: [{
      state: 'refused',
      cause: {
        kind: 'source-rejected',
        message: INCLUDE_REFUSED_MESSAGE,
        place: { path: 'src/lib.rt', line: 2, column: 5 },
      },
    }],
    // The check behind the proof is what refuses the crate.
    findings: includeUnreadFindings,
  }),
  buildProofSample({
    title: 'answers that it cannot check a crate with code the proofs do not support yet',
    recordingName: 'language-feature-unsupported',
    packages: [greetingLenderPackage, shoutPackage],
    answers: [
      { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['language-feature'] } },
      buildDependencyUncheckableAnswer(greetingLenderPackage),
    ],
    findings: buildUndecidingFindings([
      { path: 'src/lib.rt', line: 1, column: 1 },
      { path: 'src/lib.rt', line: 3, column: 5 },
    ].map((place) =>
    {
      return {
        crateName: greetingName,
        message:
          "proofs don't support an associated type that takes both a lifetime and a type, or a type with associated types, yet",
        place: place,
      };
    })),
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
    findings: buildUndecidingFindings([{
      crateName: shoutName,
      message: "the program needs `acme__shout::getpid`, which is foreign or which its crate's theorem leaves out",
      place: null,
    }]),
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
    findings: buildUndecidingFindings([{
      crateName: shoutName,
      message: 'a proved function uses `acme__shout::getpid`, which is foreign and unsafe',
      place: { path: 'src/lib.rt', line: 10, column: 5 },
    }]),
  }),
  buildProofSample({
    title: 'leaves each crate undecided where the proof does not end in time',
    recordingName: 'proof-timed-out',
    packages: [greetingPackage, shoutPackage],
    answers: [
      { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 2 } },
      { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 2 } },
    ],
    findings: { entries: [], isComplete: false },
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
    expected: buildSpecSourcesRejected({
      crateName: shoutName,
      message: 'nothing named `missing` is in scope',
      place: { path: 'bins/serve/src/main.rt', line: 2, column: 5 },
    }),
  }),
  ...buildBuiltSamples({
    title: 'builds the internal crates of a library with the programs above them',
    recordingName: 'internal-crates-built',
    packages: [greetingWithInternalCratesPackage, shoutWithSharedInternalCratePackage],
    crateNamesByProgram: { serve: 'serve', watch: 'watch' },
    functions: { contractWithoutProof: 5, withoutContract: 2 },
  }),
  buildProjectSample({
    title: 'rejects the build of a library for an error of an internal crate, at its place in the package',
    recordingName: 'build-internal-crate-rejected',
    packages: [
      greetingWithInternalCratesPackage,
      buildShoutPackageWithInternalCrates('pub fn raise(volume: u8) -> u8 {\n    missing()\n}\n'),
    ],
    method: 'buildProject',
    expected: buildSpecSourcesRejected({
      crateName: shoutName,
      message: 'nothing named `missing` is in scope',
      place: { path: 'crates/scale/src/lib.rt', line: 2, column: 5 },
    }),
  }),
  buildProjectSample({
    title: 'names the internal crate a source of a build names and its package lacks',
    recordingName: 'build-internal-crate-missing',
    packages: [greetingPackage, buildShoutPackage('use acme__shout___scale as scale;\n')],
    method: 'buildProject',
    expected: buildSpecSourcesRejected({
      crateName: shoutName,
      message: 'nothing named `acme__shout___scale` is in scope',
      place: { path: 'src/lib.rt', line: 1, column: 5 },
      unknownInternalCrateName: 'acme__shout___scale',
    }),
  }),
  buildProjectSample({
    title: 'names the internal crate of a library that a source of a build above it names',
    recordingName: 'build-internal-crate-of-dependency-rejected',
    packages: [greetingWithInternalCratesPackage, buildShoutPackage('use acme__greeting___tone as tone;\n')],
    method: 'buildProject',
    expected: buildSpecSourcesRejected({
      crateName: shoutName,
      message: 'nothing named `acme__greeting___tone` is in scope',
      place: { path: 'src/lib.rt', line: 1, column: 5 },
      unknownInternalCrateName: 'acme__greeting___tone',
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
    expected: buildSpecSourcesRejected({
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
    expected: buildSpecSourcesRejected({ crateName: appName, message: MISSING_MAIN_MESSAGE }),
  }),
  buildProjectSample({
    title: 'rejects the release build of a program without a main function in the words of the one for development',
    recordingName: 'release-build-main-missing',
    packages: [greetingPackage, shoutPackage, buildAppPackage('fn helper() {}\n')],
    method: 'buildProject',
    buildMode: 'release',
    expected: buildSpecSourcesRejected({ crateName: appName, message: MISSING_MAIN_MESSAGE }),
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
    expected: buildSpecSourcesRejected({
      crateName: appName,
      message: 'no object defines `acme__shout::extern-chosen_volume`',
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
    expected: buildSpecSourcesRejected({ crateName: appName, message: 'two items have the id 0a7575dce5020cf0' }),
  }),
  buildProjectSample({
    title: 'rejects the release build of a program above a library with an allocator of its own, in other words too',
    recordingName: 'release-build-program-allocator-rejected',
    packages: [greetingAllocatorPackage, shoutPackage, appPackage],
    method: 'buildProject',
    buildMode: 'release',
    expected: buildSpecSourcesRejected({ crateName: appName, message: '`global::extern-allocate` is defined twice' }),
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

type ShapesFunctionRow = [
  path: string,
  filePath: string,
  position: [line: number, column: number],
  body: [startByte: number, endByte: number] | null,
  resultType: string,
  hasContract: boolean,
];

const shapesFunctionRows: ShapesFunctionRow[] = [
  ['acme__shapes::Shape::width', 'src/lib.rt', [6, 5], null, 'u32', true],
  ['acme__shapes::impl-Shape-for-Square::width', 'src/lib.rt', [32, 5], [643, 672], 'u32', true],
  ['acme__shapes::impl-Grid-T-WIDTH::row_width', 'src/lib.rt', [46, 5], [977, 998], 'usize', true],
  ['acme__shapes::half', 'src/lib.rt', [53, 1], [1133, 1151], 'u32', true],
  ['acme__shapes::paint', 'src/lib.rt', [61, 1], [1205, 1218], 'acme__shapes::Square', false],
  ['acme__shapes::at_most_ten', 'src/lib.rt', [81, 1], null, 'u32', true],
  ['acme__shapes::print_length', 'src/lib.rt', [84, 1], [1728, 1759], '()', false],
  ['acme__shapes::clear', 'src/lib.rt', [89, 1], [1790, 1792], '()', false],
  ['acme__shapes::getpid', 'src/lib.rt', [92, 5], null, 'i32', false],
  ['acme__shapes::printf', 'src/lib.rt', [93, 5], null, 'i32', false],
  ['draw::draw', 'bins/draw/src/main.rt', [2, 1], [48, 50], '()', false],
  // The tool resolves its type to u8, that of the exit code.
  ['draw::main', 'bins/draw/src/main.rt', [4, 1], [62, 76], '()', false],
];

const shapesFunctions = shapesFunctionRows.map(([path, filePath, [line, column], body, resultType, hasContract]) =>
{
  return buildSpecSourceFunction({
    path: path,
    place: { path: filePath, line: line, column: column },
    body: body === null ? null : { startByte: body[0], endByte: body[1] },
    resultType: resultType,
    hasContract: hasContract,
  });
});

const shapesForeignPaths = ['acme__shapes::getpid', 'acme__shapes::printf'];

const shapesCrateFunctions = shapesFunctions.map((sourceFunction) =>
{
  return buildSpecCrateFunction(sourceFunction.path, {
    crateName: shapesPackage.manifest.name,
    place: sourceFunction.place,
    io: sourceFunction.path === 'acme__shapes::print_length' ? 'any' : 'none',
    isForeignCode: shapesForeignPaths.includes(sourceFunction.path),
  });
});

const buildCrateFunctionsSample = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  functions: CrateFunction[];
}): SampleRun =>
{
  return {
    title: params.title,
    recordingName: params.recordingName,
    packages: params.packages,
    method: 'loadCrateFunctions',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: ({ proofInputDigest }) =>
    {
      return {
        success: true,
        value: { kind: 'loaded', functions: params.functions, proofInputDigest: proofInputDigest },
      };
    },
  };
};

const functionsRuns: SampleRun[] = [
  buildProjectSample({
    title:
      'answers each function of the sources in their order, those of a program too, and none the compiler writes into one',
    recordingName: 'contracts-loaded',
    packages: [shapesPackage],
    method: 'loadFunctions',
    expected: { success: true, value: { kind: 'loaded', functions: shapesFunctions } },
  }),
  buildCrateFunctionsSample({
    title: 'says of each function of the sources what it may do, and answers the digest of a proof of them',
    recordingName: 'contracts-loaded',
    packages: [shapesPackage],
    functions: shapesCrateFunctions,
  }),
  buildCrateFunctionsSample({
    title: 'says of each function of an internal crate what it may do, as one of the package that holds the crate',
    recordingName: 'contracts-above-internal-crates',
    packages: [greetingWithInternalCratesPackage, shoutWithInternalCratesPackage],
    functions: [
      buildSpecCrateFunction('acme__greeting___tone::base_volume', {
        crateName: greetingName,
        place: { path: 'crates/tone/src/lib.rt', line: 1, column: 1 },
      }),
      buildSpecCrateFunction('acme__greeting::greeting_volume', {
        place: { path: 'src/lib.rt', line: 3, column: 1 },
      }),
      buildSpecCrateFunction('acme__shout___scale::raise', {
        crateName: shoutName,
        place: { path: 'crates/scale/src/lib.rt', line: 3, column: 1 },
      }),
      buildSpecCrateFunction('acme__shout::shout_volume', { place: { path: 'src/lib.rt', line: 9, column: 1 } }),
      buildSpecCrateFunction('acme__shout___finale::finale_volume', {
        crateName: shoutName,
        place: { path: 'crates/finale/src/lib.rt', line: 3, column: 1 },
      }),
    ],
  }),
];

const functionListingMethods = ['loadContracts', 'loadFunctions', 'loadCrateFunctions'] as const;

// The runs that list contracts stand in contracts-samples.fixtures.ts, each with a recorded document.
const contractsRejectedRuns = functionListingMethods.map((method) =>
{
  return buildProjectSample({
    title: `names the errors of sources whose contracts the compiler cannot read, as the answer of ${method}`,
    recordingName: 'contracts-rejected',
    packages: [
      buildGreetingPackage(`pub fn greeting_volume() -> Missing {
    1
}
`),
      shoutPackage,
    ],
    method: method,
    expected: buildSpecSourcesRejected({
      crateName: greetingName,
      message: 'nothing named `Missing` is in scope',
      place: { path: 'src/lib.rt', line: 1, column: 29 },
    }),
  });
});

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

const buildTestListSample = (params: {
  title: string;
  recordingName: string;
  packages: SamplePackage[];
  tests: ListedTest[];
}): SampleRun =>
{
  return {
    title: params.title,
    recordingName: params.recordingName,
    packages: params.packages,
    method: 'testProject',
    testChoice: { ...everyTestChoice, list: true },
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return { success: true, value: { kind: 'listed', tests: params.tests } };
    },
  };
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
    buildExpected: () =>
    {
      return buildSpecSourcesRejected({ crateName: shoutName, ...params.error });
    },
  };
};

const libraryTarget: TestTarget = { kind: 'library' };
const documentationTarget: TestTarget = { kind: 'documentation' };
const appTarget: TestTarget = { kind: 'program', name: programNameSchema.parse('app') };
const scaleTarget: TestAnswerTarget = { kind: 'internal-crate', name: internalCrateFolderNameSchema.parse('scale') };
const finaleTarget: TestAnswerTarget = { kind: 'internal-crate', name: internalCrateFolderNameSchema.parse('finale') };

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
  buildTestListSample({
    title: 'lists the functions and examples of the root without running any test',
    recordingName: 'library-tests-listed',
    packages: [greetingWithTestsPackage, shoutWithTestsPackage],
    tests: [
      { target: libraryTarget, name: 'tests::forges_a_report' },
      { target: libraryTarget, name: 'tests::is_louder' },
      { target: libraryTarget, name: 'tests::is_quiet' },
      { target: libraryTarget, name: 'tests::overflows' },
      { target: libraryTarget, name: 'tests::stays_calm' },
      { target: libraryTarget, name: 'tests::takes_an_hour' },
      { target: { kind: 'program', name: programNameSchema.parse('2048') }, name: 'plays' },
      { target: { kind: 'test-file', name: testFileNameSchema.parse('From-Outside') }, name: 'hears_the_shout' },
      { target: documentationTarget, name: 'src/lib.rt - (line 1)' },
      { target: documentationTarget, name: 'src/lib.rt - shout_volume (line 5)' },
      { target: documentationTarget, name: 'src/lib.rt - shout_volume (line 9)' },
    ],
  }),
  buildTestListSample({
    title: 'lists the functions and examples of a library and of its internal crates, and none of a dependency',
    recordingName: 'internal-crates-tests-listed',
    packages: [greetingWithInternalCratesPackage, shoutWithInternalCrateTestsPackage],
    tests: [
      { target: libraryTarget, name: 'is_ten' },
      { target: finaleTarget, name: 'ends_louder' },
      { target: scaleTarget, name: 'is_louder' },
      { target: scaleTarget, name: 'is_quiet' },
      { target: { kind: 'test-file', name: testFileNameSchema.parse('volumes') }, name: 'raises_what_it_hears' },
      { target: documentationTarget, name: 'src/lib.rt - shout_volume (line 3)' },
      { target: documentationTarget, name: 'crates/scale/src/lib.rt - raise (line 1)' },
      { target: documentationTarget, name: 'crates/scale/src/lib.rt - raise (line 4)' },
    ],
  }),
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
    title: 'answers every test and every example of a library and of its internal crates, and none of a dependency',
    recordingName: 'internal-crates-tested',
    packages: [greetingWithInternalCratesPackage, shoutWithInternalCrateTestsPackage],
    tests: [
      { target: libraryTarget, name: 'is_ten', outcome: 'passed' },
      { target: finaleTarget, name: 'ends_louder', outcome: 'passed' },
      { target: scaleTarget, name: 'is_louder', outcome: 'passed' },
      buildTestFailed(scaleTarget, 'is_quiet', {
        message: 'assertion `left == right` failed\n  left: 20\n right: 2',
        place: { path: 'crates/scale/src/lib.rt', line: 18, column: 5 },
        printedText: '',
      }),
      {
        target: { kind: 'test-file', name: testFileNameSchema.parse('volumes') },
        name: 'raises_what_it_hears',
        outcome: 'passed',
      },
      { target: documentationTarget, name: 'src/lib.rt - shout_volume (line 3)', outcome: 'passed' },
      { target: documentationTarget, name: 'crates/scale/src/lib.rt - raise (line 1)', outcome: 'passed' },
      buildTestFailed(documentationTarget, 'crates/scale/src/lib.rt - raise (line 4)', {
        message: 'assertion `left == right` failed\n  left: 20\n right: 2',
        place: { path: 'crates/scale/src/lib.rt', line: 4, column: 1 },
        printedText: '',
      }),
    ],
  }),
  buildTestSample({
    title: 'runs the tests of the internal crates with those of the library where they alone are asked for',
    recordingName: 'internal-crates-library-target-tested',
    packages: [greetingWithInternalCratesPackage, shoutWithInternalCrateTestsPackage],
    testChoice: { ...everyTestChoice, target: { kind: 'library' }, nameFilter: 'louder' },
    tests: [
      { target: finaleTarget, name: 'ends_louder', outcome: 'passed' },
      { target: scaleTarget, name: 'is_louder', outcome: 'passed' },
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
    testChoice: { ...everyTestChoice, nameFilter: '(line 4)' },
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
    testChoice: { ...everyTestChoice, target: appTarget, nameFilter: 'start', ignored: 'include' },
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

const lintRuns: SampleRun[] = [
  buildProjectSample({
    title: 'lists every lint of the root and its programs, denied ones too, and none of a dependency',
    recordingName: 'lints-found',
    packages: [greetingLintedPackage, shoutLintedPackage],
    method: 'lintProject',
    expected: {
      success: true,
      value: {
        kind: 'linted',
        lints: [
          {
            name: 'always_true',
            subject: 'contract',
            level: 'warning',
            message:
              'this `ensures` clause of `shout_volume` is true whatever `shout_volume` does, so it promises nothing: it is just `⊤`',
            suggestion:
              'say what `shout_volume` gives a caller, for example `result ≡ …` for what it returns; or remove the clause',
            place: { path: 'src/lib.rt', line: 7, column: 14 },
          },
          {
            name: 'unmet_requires',
            subject: 'contract',
            level: 'warning',
            message:
              'this `requires` clause of `serve_volume` can never be met, so no call is allowed and anything is provable of `serve_volume`: it has the conjunct `⊥`, which nothing meets',
            suggestion:
              'a stronger clause is one that some call meets, such as a bound on `guests`; a function that must never be called has the result type `!`',
            place: { path: 'bins/serve/src/main.rt', line: 4, column: 15 },
          },
          {
            name: 'unused_imports',
            subject: 'code',
            level: 'warning',
            message: 'unused import: `std::collections::BTreeMap`',
            suggestion: null,
            place: { path: 'src/lib.rt', line: 4, column: 23 },
          },
          {
            name: 'unused_variables',
            subject: 'code',
            level: 'error',
            message: 'unused variable: `factor`',
            suggestion: null,
            place: { path: 'src/lib.rt', line: 6, column: 21 },
          },
          {
            name: 'dead_code',
            subject: 'code',
            level: 'warning',
            message: 'function `helper` is never used',
            suggestion: null,
            place: { path: 'bins/serve/src/main.rt', line: 9, column: 4 },
          },
        ],
      },
    },
  }),
  buildProjectSample({
    title: 'lists the lints for what another crate marks, at the place that uses it',
    recordingName: 'lints-across-crates',
    packages: [greetingDeprecatedPackage, shoutAcrossCratesPackage],
    method: 'lintProject',
    expected: {
      success: true,
      value: {
        kind: 'linted',
        lints: [
          {
            name: 'deprecated',
            subject: 'code',
            level: 'warning',
            message: 'function `greeting_volume` is deprecated: take shout_volume',
            suggestion: null,
            place: { path: 'src/lib.rt', line: 3, column: 21 },
          },
          {
            name: 'unused_must_use',
            subject: 'code',
            level: 'warning',
            message: 'unused result of `shout_volume`, which is `#[must_use]`: use it, or write `let _ = ..`',
            suggestion: null,
            place: { path: 'bins/serve/src/main.rt', line: 4, column: 5 },
          },
        ],
      },
    },
  }),
  buildProjectSample({
    title: 'lists the lint for what a crate marks that the root reaches through another one alone',
    recordingName: 'lints-through-crate',
    packages: [
      buildGreetingPackage(`#[must_use]
pub fn greeting_volume() -> u8 {
    1
}
`),
      buildShoutPackage('pub use acme__greeting::greeting_volume;\n'),
      buildAppPackage(`fn main() {
    acme__shout::greeting_volume();
}
`),
    ],
    method: 'lintProject',
    expected: {
      success: true,
      value: {
        kind: 'linted',
        lints: [{
          name: 'unused_must_use',
          subject: 'code',
          level: 'warning',
          message: 'unused result of `greeting_volume`, which is `#[must_use]`: use it, or write `let _ = ..`',
          suggestion: null,
          place: { path: 'src/main.rt', line: 2, column: 18 },
        }],
      },
    },
  }),
  buildProjectSample({
    title: 'lists the lints of an internal crate, at their places in the package',
    recordingName: 'lints-of-internal-crate',
    packages: [
      greetingWithInternalCratesPackage,
      buildShoutPackageWithInternalCrates(`use acme__shout___tens::TEN;

pub fn raise(volume: u8) -> u8
    ensures { ⊤ }
{
    let extra = 1;
    volume * TEN
}
`),
    ],
    method: 'lintProject',
    expected: {
      success: true,
      value: {
        kind: 'linted',
        lints: [
          {
            name: 'always_true',
            subject: 'contract',
            level: 'warning',
            message:
              'this `ensures` clause of `raise` is true whatever `raise` does, so it promises nothing: it is just `⊤`',
            suggestion:
              'say what `raise` gives a caller, for example `result ≡ …` for what it returns; or remove the clause',
            place: { path: 'crates/scale/src/lib.rt', line: 4, column: 14 },
          },
          {
            name: 'unused_variables',
            subject: 'code',
            level: 'warning',
            message: 'unused variable: `extra`',
            suggestion: null,
            place: { path: 'crates/scale/src/lib.rt', line: 6, column: 9 },
          },
        ],
      },
    },
  }),
  buildProjectSample({
    title: 'names the error of a constant that the check takes and a step of the compiler does not',
    recordingName: 'lints-constant-rejected',
    packages: [buildGreetingPackage('pub const LOW: u8 = 0x1234_u16 as u8;\n')],
    method: 'lintProject',
    expected: buildSpecSourcesRejected({
      crateName: greetingName,
      message: 'computing this constant faulted: LossyCast',
      place: { path: 'src/lib.rt', line: 1, column: 1 },
    }),
  }),
  buildProjectSample({
    title: 'answers no lint for a project the compiler advises nothing against',
    recordingName: 'lints-absent',
    packages: [greetingPackage, shoutWithProgramsPackage],
    method: 'lintProject',
    expected: { success: true, value: { kind: 'linted', lints: [] } },
  }),
  buildProjectSample({
    title: 'names the errors of sources the compiler rejects, those of a dependency too, and lints nothing',
    recordingName: 'lints-rejected',
    packages: [
      buildGreetingPackage(`pub fn greeting_volume() -> u8 {
    missing
}
`),
      shoutLintedPackage,
    ],
    method: 'lintProject',
    expected: buildSpecSourcesRejected({
      crateName: greetingName,
      message: 'nothing named `missing` is in scope',
      place: { path: 'src/lib.rt', line: 2, column: 5 },
    }),
  }),
];

const strengthRuns: SampleRun[] = [
  buildProjectSample({
    title: 'locates an invalid field in a contract the build accepts',
    recordingName: 'contract-strength-rejected',
    packages: [
      buildGreetingPackage(`pub struct Byte(pub u8);
impl Byte {
    #[total]
    pub fn value(&self) -> u8
        ensures { result ≡ self.0 }
    {
        self.0
    }
}
`),
    ],
    method: 'measureStrength',
    expected: buildSpecSourcesRejected({
      crateName: greetingName,
      message:
        'record `RattleOwnership.References.RefValue` has no field `0` — the fields that can be named here are `now`',
      place: { path: 'src/lib.rt', line: 5, column: 32 },
    }),
  }),
  buildProjectSample({
    title: 'distinguishes fixed loose and open contracts of the root alone',
    recordingName: 'contract-strength',
    packages: [
      greetingPackage,
      buildShoutPackage(`pub fn twice(v: u8) -> u8
    requires { v < 128 }
    ensures { result ≡ v + v }
{
    v + v
}

// strength: loose: leave the representation free
pub fn choice() -> bool { true }

pub fn nothing() {}
`),
    ],
    method: 'measureStrength',
    expected: {
      success: true,
      value: {
        kind: 'measured',
        functions: [
          {
            name: 'twice',
            place: { path: 'src/lib.rt', line: 1, column: 1 },
            total: false,
            markedLoose: null,
            verdict: 'fixed',
          },
          {
            name: 'choice',
            place: { path: 'src/lib.rt', line: 9, column: 1 },
            total: false,
            markedLoose: 'leave the representation free',
            verdict: 'loose',
            witness: { inputs: '', first: 'result = false', second: 'result = true' },
          },
          {
            name: 'nothing',
            place: { path: 'src/lib.rt', line: 11, column: 1 },
            total: false,
            markedLoose: null,
            verdict: 'open',
            reason: 'it returns nothing and changes no `&mut` parameter',
          },
        ],
      },
    },
  }),
];

export const sampleRuns: SampleRun[] = [
  ...proofRuns,
  ...buildRuns,
  ...testRuns,
  ...contractsRejectedRuns,
  ...functionsRuns,
  ...lintRuns,
  ...strengthRuns,
];

// As much of the recipe of a proof kit as the adapter reads.
const SAMPLE_RECIPE_TEXT = JSON.stringify([
  { mnemonic: 'RattleLogic', label: '//bazel:checked_logic', args: ['logic', '--logic', 'std=antt/lib/src'] },
]);

// The folder of a release as the adapter looks at it, which is its proof kit alone.
export const createReleaseFolder = async (): Promise<string> =>
{
  const releaseFolderPath = await createTemporaryFolder();

  await mkdir(join(releaseFolderPath, 'prove'));
  await writeFile(join(releaseFolderPath, 'prove', 'recipe.json'), SAMPLE_RECIPE_TEXT);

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

export const specContainerFolders: ContainerFolders = {
  toolchainFolderPath: '/in/toolchain',
  workFolderPath: '/in/work',
};

// Writes the packages into the folder, with a work folder beside them that nothing created yet. The run serves every
// method of the adapter.
export const createSampleRun = async (params: {
  // A new temporary one when left out, which only a running test can create.
  folderPath?: string;
  packages: SamplePackage[];
  toolchain: InstalledProofToolchain;
  buildMode: BuildMode;
  testChoice?: TestChoice;
  timeoutSeconds: number | null;
}): Promise<ProofRun & BuildRun & TestRun> =>
{
  const folderPath = params.folderPath ?? await createTemporaryFolder();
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
    folders: getToolFolders(await createTemporaryFolder(), join),
    basis: { compilerIntegrity: run.toolchain.integrities.compilerIntegrity, proofSystem: cargoRattleIdentity },
  });

  if (!written.success)
  {
    throw new Error(`The other layout of the project could not be written: ${written.error.message}`);
  }

  return written.value.proofInputDigest;
};

// On this machine, and without taking built crates, unless the spec says otherwise.
export const buildSpecHost = (host: Pick<ToolHost, 'startTool'> & Partial<ToolHost>): ToolHost =>
{
  return {
    pythonPath: '/usr/bin/python3',
    pathVariable: '/usr/bin:/bin',
    containerFolders: null,
    crateTakerPath: null,
    ...host,
  };
};

export const createSampleProofSystem = (params: {
  workFolderPath: string;
  pythonPath: string;
  startTool: StartTool;
}): ProofSystem =>
{
  return createCargoRattle(buildSpecHost({
    pythonPath: params.pythonPath,
    // No program stands there, so no run rests on one of the machine, such as a C compiler.
    pathVariable: join(params.workFolderPath, 'no-programs'),
    startTool: params.startTool,
  }));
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
  const proofSystem = createSampleProofSystem({
    workFolderPath: run.workFolderPath,
    pythonPath: params.pythonPath,
    startTool: params.tool.startTool,
  });
  const result = await proofSystem[params.sampleRun.method]({ ...run, names: [] });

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
