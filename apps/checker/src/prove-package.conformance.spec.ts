import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { SampleProjectName, SampleProof, SampleProofNames } from '@rattlebell/proof-system/built-crates.fixtures';
import type { BuiltCrate, CrateAnswer, InstalledProofToolchain } from '@rattlebell/proof-system/proof-system';

import type { PackedPackage } from './prover-job.fixtures.ts';
import type { ProverReport } from './prover-job.ts';

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { createRegistryClient } from '@rattlebell/contract/client';
import { packageNameSchema } from '@rattlebell/contract/names';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';
import {
  buildPackedFilePath,
  collectBuiltCrate,
  collectSampleCrate,
  crateTakerPath,
  foreignFunctionPackages,
  loadBuiltFile,
  proveSampleProjects,
  putBuiltFile,
  sampleLibraryPackages,
} from '@rattlebell/proof-system/built-crates.fixtures';
import { getMadeCratesFolderPath, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';
import { loadReleaseToolchain, releaseFolderPath } from '@rattlebell/proof-system/release.fixtures';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildCheckedPackage } from './checked-packages.fixtures.ts';
import { createCheckerProofSystem, proveJob } from './prove-package.ts';
import { createSpecProverJob, packSamplePackages } from './prover-job.fixtures.ts';
import { buildProofFolderPath } from './prover-job.ts';

const PROOF_TIMEOUT_MS = 30 * 60 * 1000;

type JobRun = {
  report: ProverReport;
  // The answer to each package, of which the report holds that of the root alone; none where the proof failed.
  outcome: { crates: CrateAnswer[]; };
  toolStartCount: number;
  seconds: number;
  // Where the proof leaves the files of each crate it made.
  madeCratesFolderPath: string;
};

const proveSpecJob = async (params: {
  toolchain: InstalledProofToolchain;
  // The root last.
  packages: PackedPackage[];
  builtCrates: BuiltCrate[];
}): Promise<JobRun> =>
{
  const startedAtMs = Date.now();
  const job = await createSpecProverJob({
    folderPath: await createTemporaryFolder(),
    packages: params.packages,
    toolchain: params.toolchain,
    builtCrates: params.builtCrates,
    proofDeadlineMs: startedAtMs + PROOF_TIMEOUT_MS,
  });
  let toolStartCount = 0;
  let crates: CrateAnswer[] = [];
  const proofSystem = createCheckerProofSystem({
    pathVariable: process.env['PATH'] ?? '',
    crateTakerPath: crateTakerPath,
    startTool: (tool) =>
    {
      toolStartCount += 1;

      return startNativeTool(tool);
    },
  });
  const report = await proveJob({
    job: job,
    proofSystem: {
      proveProject: async (run) =>
      {
        const outcome = await proofSystem.proveProject(run);

        crates = outcome.success ? outcome.value.crates : [];

        return outcome;
      },
    },
    now: () => Date.now(),
    reportLine: () =>
    {
      // The report names what a case asserts.
    },
  });

  return {
    report: report,
    outcome: { crates: crates },
    toolStartCount: toolStartCount,
    seconds: (Date.now() - startedAtMs) / 1000,
    madeCratesFolderPath: getMadeCratesFolderPath(buildProofFolderPath(job)),
  };
};

type PublishedVersion = Pick<PackedPackage, 'name' | 'version' | 'integrity'>;

const buildPublishedVersion = (name: string, version: string, integrity: string): PublishedVersion =>
{
  return {
    name: packageNameSchema.parse(name),
    version: versionSchema.parse(version),
    integrity: integritySchema.parse(integrity),
  };
};

const hexVersion = buildPublishedVersion(
  'rattlebell__hex',
  '0.1.1',
  'sha256-Hv60DqJqfe5KixZWa/BCj/9BS+WZivP5+cNhKvNhbt4=',
);

const tracingDependencyVersions = [
  buildPublishedVersion('rattlebell__base64', '0.1.1', 'sha256-2wQNaPQHzXweqnCFrOvBj18dIBnMXuoSsF4M2JUg+Lw='),
  buildPublishedVersion('rattlebell__datetime', '0.1.2', 'sha256-uX6/yIxCtlll4iyG5Wzu0brGJwF4xwhHeDWJUKDc/iE='),
  hexVersion,
  buildPublishedVersion('rattlebell__json', '0.1.1', 'sha256-xWQIsNXG/R5fM8DObEICxbQQ1F++wVTI6lJX7AokqFI='),
];

const tracingVersion = buildPublishedVersion(
  'rattlebell__tracing',
  '0.1.1',
  'sha256-hhwc3GM46rXFtk8+hjVMWZdzISoWB2un2vwzH4Rc4Rg=',
);

// The proof holds the tarball to the integrity when it unpacks it.
const loadPublishedPackage = async (publishedVersion: PublishedVersion): Promise<PackedPackage> =>
{
  const registryClient = createRegistryClient({ baseUrl: PRODUCTION_ORIGIN, fetch: fetch, token: null });
  const answer = await registryClient.fetchTarball({
    name: publishedVersion.name,
    version: publishedVersion.version,
    isCi: false,
  });

  if (!answer.success)
  {
    throw new Error(answer.error.message);
  }

  return { ...publishedVersion, tarball: Buffer.from(await answer.value.arrayBuffer()) };
};

// A library over rattlebell__hex with a program beside it.
const buildDumpPackage = (): PackedPackage =>
{
  return buildCheckedPackage({
    name: packageNameSchema.parse('acme__dump'),
    version: versionSchema.parse('1.0.0'),
    dependencies: { [hexVersion.name]: `^${hexVersion.version}` },
    extraFiles: {
      'src/lib.rt': `use rattlebell__hex::encode;

pub fn dump_text() -> String {
    encode(&[1, 2])
}
`,
      'bins/dump/src/main.rt': `use acme__dump::dump_text;

fn main() {
    let _ = dump_text();
}
`,
    },
  });
};

const [greetingPackage, shoutPackage] = sampleLibraryPackages.honest;

const greetingTypingFileName = `${greetingPackage.manifest.name}.typing`;

type UndecidedCase = {
  title: string;
  projectName: SampleProjectName;
  // The package whose crate is handed over, from the files these proofs made.
  builtPackage: typeof greetingPackage;
  proofNames: SampleProofNames;
  // The crate goes over as it is when left out.
  changeCrate?: (builtCrate: BuiltCrate) => Promise<BuiltCrate>;
  // A part of the cause.
  causeText: string;
  // Whether the report names the cause as a mismatch of a file too.
  isMismatch: boolean;
  toolStartCount: number;
};

const undecidedCases: UndecidedCase[] = [
  {
    title: 'before the tool starts, for a crate without its typing',
    projectName: 'falseContract',
    builtPackage: greetingPackage,
    proofNames: ['falseContract'],
    causeText: greetingTypingFileName,
    isMismatch: false,
    toolStartCount: 0,
  },
  {
    title: 'for a crate of a false contract with the typing of the true one, which the verdict refuses',
    projectName: 'falseContract',
    builtPackage: greetingPackage,
    proofNames: ['falseContract', 'honest'],
    causeText: `it was handed the built crates ${greetingPackage.manifest.name}`,
    isMismatch: false,
    toolStartCount: 1,
  },
  {
    title: 'for a crate whose theorem leaves out the module of a false contract, which the verdict refuses',
    projectName: 'falseModule',
    builtPackage: greetingPackage,
    proofNames: ['falseModule'],
    causeText: `it was handed the built crates ${greetingPackage.manifest.name}`,
    isMismatch: false,
    toolStartCount: 1,
  },
  {
    title: 'before the tool starts, for the crate of the package under check',
    projectName: 'honest',
    builtPackage: shoutPackage,
    proofNames: ['honest'],
    causeText:
      `the crate ${shoutPackage.manifest.name} was handed over as built, and it is of the package the proof is for`,
    isMismatch: false,
    toolStartCount: 0,
  },
  {
    title: 'before the tool starts, for a file of another hash than its own',
    projectName: 'honest',
    builtPackage: greetingPackage,
    proofNames: ['honest'],
    changeCrate: async (builtCrate) =>
    {
      const bytes = await loadBuiltFile(builtCrate, greetingTypingFileName);
      const sizedIntegrity = { integrity: computeIntegrity(Buffer.from('another file')), sizeBytes: bytes.length };

      return { ...builtCrate, files: { ...builtCrate.files, [greetingTypingFileName]: sizedIntegrity } };
    },
    causeText:
      `the file ${greetingTypingFileName} of the built crate ${greetingPackage.manifest.name} with the integrity`,
    isMismatch: true,
    toolStartCount: 0,
  },
  {
    title: 'before the tool starts, for a file with one byte changed in its packed form',
    projectName: 'honest',
    builtPackage: greetingPackage,
    proofNames: ['honest'],
    changeCrate: async (builtCrate) =>
    {
      const packedFilePath = buildPackedFilePath(builtCrate, greetingTypingFileName);
      const packedBytes = await readFile(packedFilePath);
      const place = Math.floor(packedBytes.length / 2);

      packedBytes.writeUInt8(packedBytes.readUInt8(place) ^ 0xff, place);
      await writeFile(packedFilePath, packedBytes);

      return builtCrate;
    },
    causeText: `the file ${greetingTypingFileName} of the built crate ${greetingPackage.manifest.name}`,
    isMismatch: true,
    toolStartCount: 0,
  },
  {
    title: 'before the tool starts, for a file that unpacks to more than its size',
    projectName: 'honest',
    builtPackage: greetingPackage,
    proofNames: ['honest'],
    changeCrate: async (builtCrate) =>
    {
      const bytes = await loadBuiltFile(builtCrate, greetingTypingFileName);

      await putBuiltFile({
        builtCrate: builtCrate,
        fileName: greetingTypingFileName,
        bytes: Buffer.concat([bytes, Buffer.from('more')]),
      });

      return builtCrate;
    },
    causeText:
      `bytes expected of the file ${greetingTypingFileName} of the built crate ${greetingPackage.manifest.name}`,
    isMismatch: true,
    toolStartCount: 0,
  },
];

type TakingCase = {
  title: string;
  // The root last. The second run takes the crate of each one below it.
  loadPackages: () => Promise<PackedPackage[]>;
  // Of the root.
  programNames: string[];
  // The functions both runs name as assumed.
  assumedFunctionNames: string[];
};

const takingCases: TakingCase[] = [
  {
    title: 'a library with a program over rattlebell__hex',
    loadPackages: async () => [await loadPublishedPackage(hexVersion), buildDumpPackage()],
    programNames: ['dump'],
    assumedFunctionNames: [],
  },
  {
    title: 'rattlebell__tracing over its four dependencies',
    loadPackages: () => Promise.all([...tracingDependencyVersions, tracingVersion].map(loadPublishedPackage)),
    programNames: [],
    assumedFunctionNames: [],
  },
  {
    title: 'a program over a library that declares a foreign function',
    loadPackages: () => Promise.resolve(packSamplePackages(foreignFunctionPackages)),
    programNames: ['app'],
    assumedFunctionNames: ['acme__shout::getpid'],
  },
];

const buildProvedAnswer = (assumed: { functionNames: string[]; isComplete: boolean; }): CheckAnswer =>
{
  return { state: 'accepted', cause: { kind: 'proved', assumed: assumed } };
};

describe.runIf(releaseFolderPath !== undefined)('proveJob with a release', () =>
{
  let toolchain: InstalledProofToolchain;

  beforeAll(async () =>
  {
    ({ toolchain } = await loadReleaseToolchain());
  });

  describe('over the sample projects', () =>
  {
    let sampleProofs: Record<SampleProjectName, SampleProof>;

    beforeAll(async () =>
    {
      const folderPath = await mkdtemp(join(tmpdir(), 'rattlebell-spec-'));

      sampleProofs = await proveSampleProjects(folderPath, toolchain);

      return () => rm(folderPath, { recursive: true, force: true });
    }, PROOF_TIMEOUT_MS);

    for (const undecidedCase of undecidedCases)
    {
      it(`ends undecided ${undecidedCase.title}`, { timeout: PROOF_TIMEOUT_MS }, async () =>
      {
        const builtCrate = await collectSampleCrate({
          sampleProofs: sampleProofs,
          samplePackage: undecidedCase.builtPackage,
          proofNames: undecidedCase.proofNames,
        });
        const { report, toolStartCount } = await proveSpecJob({
          toolchain: toolchain,
          packages: packSamplePackages(sampleLibraryPackages[undecidedCase.projectName]),
          builtCrates: [await undecidedCase.changeCrate?.(builtCrate) ?? builtCrate],
        });
        const cause = expect.stringContaining(undecidedCase.causeText) as unknown;

        expect({ ...report, toolStartCount: toolStartCount }).toEqual({
          answer: { state: 'undecided', cause: { kind: 'no-verdict', message: cause } },
          programs: [],
          builtCrateMismatch: undecidedCase.isMismatch ? cause : null,
          toolStartCount: undecidedCase.toolStartCount,
        });
      });
    }
  });

  for (const { title, loadPackages, programNames, assumedFunctionNames } of takingCases)
  {
    it(`answers for ${title} as the full proof does, from the crates that proof made`, {
      timeout: 2 * PROOF_TIMEOUT_MS,
    }, async () =>
    {
      const packages = await loadPackages();
      const dependencies = packages.slice(0, -1);
      const fullRun = await proveSpecJob({ toolchain: toolchain, packages: packages, builtCrates: [] });
      const builtCrates = await Promise.all(
        dependencies.map((dependency) => collectBuiltCrate({ manifest: dependency, proofs: [fullRun] })),
      );
      const takingRun = await proveSpecJob({ toolchain: toolchain, packages: packages, builtCrates: builtCrates });

      process.stdout.write(
        `${title}: ${fullRun.seconds} s for the full proof, ${takingRun.seconds} s with the crates taken\n`,
      );

      expect(fullRun.report.answer).toEqual(
        buildProvedAnswer({ functionNames: assumedFunctionNames, isComplete: true }),
      );
      expect(fullRun.report.programs.map((program) => program.name)).toEqual(programNames);
      expect(takingRun.report).toEqual(fullRun.report);
      expect(takingRun.outcome).toEqual(fullRun.outcome);
    });
  }
});
