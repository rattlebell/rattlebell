import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type {
  BuildOutcome,
  ContractClause,
  ContractsOutcome,
  ContractType,
  CrateAnswer,
  FunctionContract,
  InstalledProofToolchain,
  ProofOutcome,
} from '../proof-system.ts';
import type { SamplePackage } from './sample-packages.fixtures.ts';
import type { StartTool } from './tool-run.ts';

import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { compilerIdentitySchema } from '@rattlebell/contract/compilers';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import { createCargoRattle } from '../cargo-rattle.ts';
import {
  appName,
  appPackage,
  buildAppPackage,
  buildGreetingPackage,
  buildShoutPackage,
  buildShoutPackageWith,
  greetingName,
  greetingPackage,
  greetingTextPackage,
  greetingWithoutTextPackage,
  shapesName,
  shapesPackage,
  shoutName,
  shoutPackage,
  writeSampleProject,
} from './sample-packages.fixtures.ts';

type SampleOutcome = ProofOutcome | BuildOutcome | ContractsOutcome;

// One run of the adapter with the answer it gives. The spec of the adapter replays what the tool wrote for it, and the
// conformance spec runs it against a release.
export type SampleRun = {
  // Completes a sentence that starts with it, such as "accepts each crate of a library".
  title: string;
  recordingName: string;
  // The root last.
  packages: SamplePackage[];
  method: 'proveProject' | 'buildProject' | 'loadContracts';
  timeoutSeconds: number;
  buildExpected: (workFolderPath: string) => BellResult<SampleOutcome>;
};

const buildSampleAnswer = (name: PackageName, answer: CheckAnswer): CrateAnswer =>
{
  return { name: name, version: versionSchema.parse('1.2.0'), answer: answer };
};

const buildProvedAnswer = (assumedFunctionNames: string[]): CheckAnswer =>
{
  return {
    state: 'accepted',
    cause: { kind: 'proved', assumed: { functionNames: assumedFunctionNames, isComplete: true } },
  };
};

const undecidedInRefusedRun: CheckAnswer = {
  state: 'undecided',
  cause: {
    kind: 'no-verdict',
    message: 'the proof ended at another package of the project, before it covered this one',
  },
};

const buildDependencyRefusedAnswer = (name: PackageName): CheckAnswer =>
{
  return {
    state: 'refused',
    cause: { kind: 'dependency-refused', name: name, version: versionSchema.parse('1.2.0') },
  };
};

const RUN_TIMEOUT_SECONDS = 300;

const proofRuns: SampleRun[] = [
  {
    title: 'accepts each crate of a library, which it proves below a program of its own',
    recordingName: 'library-proved',
    packages: [greetingPackage, shoutPackage],
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, buildProvedAnswer([])),
            buildSampleAnswer(shoutName, buildProvedAnswer([])),
          ],
        },
      };
    },
  },
  {
    title: 'accepts a program with each crate below it',
    recordingName: 'program-proved',
    packages: [greetingPackage, shoutPackage, appPackage],
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, buildProvedAnswer([])),
            buildSampleAnswer(shoutName, buildProvedAnswer([])),
            buildSampleAnswer(appName, buildProvedAnswer([])),
          ],
        },
      };
    },
  },
  {
    title: 'names a foreign function a crate declares and nothing calls as assumed, for that crate alone',
    recordingName: 'foreign-function-declared',
    packages: [greetingPackage, buildShoutPackageWith('unsafe extern "C" {\n    pub fn getpid() -> i32;\n}\n')],
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, buildProvedAnswer([])),
            buildSampleAnswer(shoutName, buildProvedAnswer(['acme__shout::getpid'])),
          ],
        },
      };
    },
  },
  {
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
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, {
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
            }),
            buildSampleAnswer(shoutName, buildDependencyRefusedAnswer(greetingName)),
            buildSampleAnswer(appName, buildDependencyRefusedAnswer(greetingName)),
          ],
        },
      };
    },
  },
  {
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
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, undecidedInRefusedRun),
            buildSampleAnswer(shoutName, {
              state: 'refused',
              cause: {
                kind: 'source-rejected',
                message: 'nothing named `missing` is in scope',
                place: { path: 'src/lib.rt', line: 4, column: 25 },
              },
            }),
          ],
        },
      };
    },
  },
  {
    title: 'answers that it cannot check a crate that includes a file beside its code',
    recordingName: 'included-text-unseen',
    packages: [greetingTextPackage],
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, {
              state: 'uncheckable',
              cause: { kind: 'setting-unsupported', settings: ['include'] },
            }),
          ],
        },
      };
    },
  },
  {
    title: 'refuses a crate that includes a file its package lacks',
    recordingName: 'included-text-missing',
    packages: [greetingWithoutTextPackage],
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, {
              state: 'refused',
              cause: {
                kind: 'source-rejected',
                message:
                  "`include_str!` needs a UTF-8 file, and `include_bytes!` any file, inside the folder of the crate's root; neither can get its path from a macro",
                place: { path: 'src/lib.rt', line: 2, column: 5 },
              },
            }),
          ],
        },
      };
    },
  },
  {
    title: 'refuses a program without a main function',
    recordingName: 'main-missing',
    packages: [greetingPackage, shoutPackage, buildAppPackage('fn helper() {}\n')],
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, undecidedInRefusedRun),
            buildSampleAnswer(shoutName, undecidedInRefusedRun),
            buildSampleAnswer(appName, {
              state: 'refused',
              cause: {
                kind: 'source-rejected',
                message: "in `Program`: `Rattle.acme__app.contracts` doesn't export `main-claim`",
                place: null,
              },
            }),
          ],
        },
      };
    },
  },
  {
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
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, undecidedInRefusedRun),
            buildSampleAnswer(shoutName, {
              state: 'uncheckable',
              cause: { kind: 'foreign-call', functionNames: ['acme__shout::getpid'] },
            }),
            buildSampleAnswer(appName, {
              state: 'uncheckable',
              cause: {
                kind: 'dependency-uncheckable',
                name: shoutName,
                version: versionSchema.parse('1.2.0'),
              },
            }),
          ],
        },
      };
    },
  },
  {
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
    method: 'proveProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          crates: [
            buildSampleAnswer(greetingName, undecidedInRefusedRun),
            buildSampleAnswer(shoutName, {
              state: 'uncheckable',
              cause: { kind: 'foreign-call', functionNames: ['acme__shout::getpid'] },
            }),
          ],
        },
      };
    },
  },
  {
    title: 'leaves each crate undecided where the proof does not end in time',
    recordingName: 'proof-timed-out',
    packages: [greetingPackage, shoutPackage],
    method: 'proveProject',
    timeoutSeconds: 2,
    buildExpected: () =>
    {
      const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 2 } };

      return {
        success: true,
        value: { crates: [buildSampleAnswer(greetingName, answer), buildSampleAnswer(shoutName, answer)] },
      };
    },
  },
];

const buildRuns: SampleRun[] = [
  {
    title: 'builds a program and answers the path of its executable',
    recordingName: 'program-built',
    packages: [greetingPackage, shoutPackage, appPackage],
    method: 'buildProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: (workFolderPath) =>
    {
      return {
        success: true,
        value: { kind: 'built', programFilePath: join(workFolderPath, 'target', 'debug', 'acme__app') },
      };
    },
  },
  {
    title: 'builds a library, which has no executable',
    recordingName: 'library-built',
    packages: [greetingPackage, shoutPackage],
    method: 'buildProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return { success: true, value: { kind: 'built', programFilePath: null } };
    },
  },
  {
    title: 'builds a crate that includes a file beside its code',
    recordingName: 'included-text-built',
    packages: [greetingTextPackage],
    method: 'buildProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return { success: true, value: { kind: 'built', programFilePath: null } };
    },
  },
  {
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
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          kind: 'sources-rejected',
          errors: [{
            crateName: shoutName,
            message: 'nothing named `missing` is in scope',
            place: { path: 'src/lib.rt', line: 4, column: 25 },
          }],
        },
      };
    },
  },
  {
    title: 'rejects the build of a program without a main function, which no check of its sources finds',
    recordingName: 'build-main-missing',
    packages: [greetingPackage, shoutPackage, buildAppPackage('fn helper() {}\n')],
    method: 'buildProject',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          kind: 'sources-rejected',
          errors: [{
            crateName: appName,
            message: "`acme__app::main` must be defined in the crate's root, with no parameters and no `async`",
            place: null,
          }],
        },
      };
    },
  },
  {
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
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: false,
        error: {
          code: 'build-failed',
          message:
            `cargo-rattle build failed for a cause outside the sources of the project: the program calls foreign code through \`getpid\`, so linking it needs a C compiler (\`cc\`, \`gcc\` or \`clang\`), and none is in PATH
help: install one (Debian and Ubuntu: \`apt install gcc\`; Fedora: \`dnf install gcc\`; Alpine: \`apk add gcc musl-dev\`) and build again`,
          fix: 'Fix the cause it names on this machine or in the toolchain, then run the same command again.',
        },
      };
    },
  },
];

const sideType: ContractType = { written: 'Side', resolved: 'u32' };

const positiveWidthClause: ContractClause = {
  keyword: 'ensures',
  name: 'positive',
  text: 'result ≥ 1',
  isAboutRawMemory: false,
  place: { path: 'src/lib.rt', line: 5, column: 9 },
};

const shapesFunctions: FunctionContract[] = [
  {
    crateName: shapesName,
    path: 'acme__shapes::Shape::width',
    place: { path: 'src/lib.rt', line: 4, column: 5 },
    signature: 'fn width(&self) -> Side',
    parameters: [{ name: 'self', passing: 'shared', type: { written: null, resolved: '&Self' } }],
    resultType: sideType,
    clauses: [positiveWidthClause],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isAssumed: false,
    isExported: true,
  },
  {
    crateName: shapesName,
    path: 'acme__shapes::impl-Shape-for-Square::width',
    place: { path: 'src/lib.rt', line: 13, column: 5 },
    signature: 'fn width(&self) -> Side',
    parameters: [{ name: 'self', passing: 'shared', type: { written: null, resolved: '&acme__shapes::Square' } }],
    resultType: sideType,
    clauses: [positiveWidthClause],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isAssumed: false,
    isExported: true,
  },
  {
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
    isComplete: true,
    isTotal: true,
    isPanicFree: true,
    isAssumed: false,
    isExported: true,
  },
  {
    crateName: shapesName,
    path: 'acme__shapes::clear',
    place: { path: 'src/lib.rt', line: 26, column: 1 },
    signature: 'fn clear(sides: &mut [Side])',
    parameters: [{ name: 'sides', passing: 'mutable', type: { written: '&mut [Side]', resolved: '&mut [u32]' } }],
    resultType: { written: null, resolved: '()' },
    clauses: [],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isAssumed: false,
    isExported: false,
  },
  {
    crateName: shapesName,
    path: 'acme__shapes::getpid',
    place: { path: 'src/lib.rt', line: 29, column: 5 },
    signature: 'safe fn getpid() -> i32',
    parameters: [],
    resultType: { written: 'i32', resolved: 'i32' },
    clauses: [],
    isComplete: true,
    isTotal: false,
    isPanicFree: false,
    isAssumed: true,
    isExported: false,
  },
];

const contractsRuns: SampleRun[] = [
  {
    title: 'reads the contract of each function of the sources, in their order and without the program above a library',
    recordingName: 'contracts-loaded',
    packages: [shapesPackage],
    method: 'loadContracts',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return { success: true, value: { kind: 'loaded', functions: shapesFunctions } };
    },
  },
  {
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
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
    buildExpected: () =>
    {
      return {
        success: true,
        value: {
          kind: 'sources-rejected',
          errors: [{
            crateName: greetingName,
            message: 'nothing named `Missing` is in scope',
            place: { path: 'src/lib.rt', line: 1, column: 29 },
          }],
        },
      };
    },
  },
];

export const sampleRuns: SampleRun[] = [...proofRuns, ...buildRuns, ...contractsRuns];

// The SHA-256 of the compiler of the release every recording was made with, the preview 3 of the Rattle Foundation.
export const RECORDED_COMPILER_INTEGRITY = integritySchema.parse('sha256-M1Jbpl23hklOGxNb0G1pN9/n0iJnJH5o9sCZgKZnbMU=');

export const buildSampleToolchain = (releaseFolderPath: string): InstalledProofToolchain =>
{
  const archiveIntegrity = integritySchema.parse(`sha256-${'a'.repeat(42)}A=`);

  return {
    compiler: compilerIdentitySchema.parse({
      distribution: 'rattle-foundation',
      version: '0.1.0-preview.3',
      commit: '5e4eded2ac5599c3f13a62d70219694c4853e85e',
      target: 'x86_64-linux',
    }),
    integrities: {
      compilerIntegrity: RECORDED_COMPILER_INTEGRITY,
      buildIntegrity: archiveIntegrity,
      proofKitIntegrity: archiveIntegrity,
    },
    folderPath: releaseFolderPath,
  };
};

export type SampleRunResult = {
  result: BellResult<SampleOutcome>;
  expected: BellResult<SampleOutcome>;
};

export const runSample = async (params: {
  sampleRun: SampleRun;
  releaseFolderPath: string;
  pythonPath: string;
  startTool: StartTool;
}): Promise<SampleRunResult> =>
{
  const folderPath = await createTemporaryFolder();
  const workFolderPath = join(folderPath, 'work');
  const cargoRattle = createCargoRattle({
    pythonPath: params.pythonPath,
    // No program stands there, so no run rests on one of the machine, such as a C compiler.
    pathVariable: join(folderPath, 'no-programs'),
    startTool: params.startTool,
  });

  return {
    result: await cargoRattle[params.sampleRun.method]({
      project: await writeSampleProject(join(folderPath, 'packages'), params.sampleRun.packages),
      toolchain: buildSampleToolchain(params.releaseFolderPath),
      workFolderPath: workFolderPath,
      timeoutSeconds: params.sampleRun.timeoutSeconds,
      reportLine: () =>
      {
        // No sample reads what the tool writes for a person.
      },
    }),
    expected: params.sampleRun.buildExpected(workFolderPath),
  };
};
