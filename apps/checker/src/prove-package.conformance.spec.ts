import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { SampleProjectName, SampleProof } from '@rattlebell/proof-system/built-crates.fixtures';
import type { BuiltCrate, InstalledProofToolchain } from '@rattlebell/proof-system/proof-system';

import type { PackedPackage } from './prover-job.fixtures.ts';
import type { ProverReport } from './prover-job.ts';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { createRegistryClient } from '@rattlebell/contract/client';
import { packageNameSchema } from '@rattlebell/contract/names';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';
import {
  collectBuiltCrate,
  crateTakerPath,
  getMadeCratesFolderPath,
  proveSampleProjects,
  sampleLibraryPackages,
} from '@rattlebell/proof-system/built-crates.fixtures';
import { startNativeTool } from '@rattlebell/proof-system/cargo-rattle';
import { loadReleaseToolchain, releaseFolderPath } from '@rattlebell/proof-system/release.fixtures';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildCheckedPackage } from './checked-packages.fixtures.ts';
import { buildProofFolderPath, createCheckerProofSystem, proveJob } from './prove-package.ts';
import { createSpecProverJob, packSamplePackages } from './prover-job.fixtures.ts';

const PROOF_TIMEOUT_MS = 30 * 60 * 1000;

type JobRun = {
  report: ProverReport;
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
  const report = await proveJob({
    job: job,
    proofSystem: createCheckerProofSystem({
      pathVariable: process.env['PATH'] ?? '',
      crateTakerPath: crateTakerPath,
      startTool: (tool) =>
      {
        toolStartCount += 1;

        return startNativeTool(tool);
      },
    }),
    now: () => Date.now(),
    reportLine: () =>
    {
      // The report names what a case asserts.
    },
  });

  return {
    report: report,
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
  // The crate that is handed over, from the proofs of the sample projects.
  collectCrate: (sampleProofs: Record<SampleProjectName, SampleProof>) => Promise<BuiltCrate>;
  // A part of the cause.
  causeText: string;
  toolStartCount: number;
};

const undecidedCases: UndecidedCase[] = [
  {
    title: 'before the tool starts, for a crate without its typing',
    projectName: 'falseContract',
    collectCrate: ({ falseContract }) =>
    {
      return collectBuiltCrate(greetingPackage.manifest, [falseContract.madeCratesFolderPath]);
    },
    causeText: greetingTypingFileName,
    toolStartCount: 0,
  },
  {
    title: 'for a crate of a false contract with the typing of the true one, which the verdict refuses',
    projectName: 'falseContract',
    collectCrate: ({ falseContract, honest }) =>
    {
      return collectBuiltCrate(greetingPackage.manifest, [
        falseContract.madeCratesFolderPath,
        honest.madeCratesFolderPath,
      ]);
    },
    causeText: `it was handed the built crates ${greetingPackage.manifest.name}`,
    toolStartCount: 1,
  },
  {
    title: 'for a crate whose theorem leaves out the module of a false contract, which the verdict refuses',
    projectName: 'falseModule',
    collectCrate: ({ falseModule }) =>
    {
      return collectBuiltCrate(greetingPackage.manifest, [falseModule.madeCratesFolderPath]);
    },
    causeText: `it was handed the built crates ${greetingPackage.manifest.name}`,
    toolStartCount: 1,
  },
  {
    title: 'before the tool starts, for the crate of the package under check',
    projectName: 'honest',
    collectCrate: ({ honest }) =>
    {
      return collectBuiltCrate(shoutPackage.manifest, [honest.madeCratesFolderPath]);
    },
    causeText:
      `the crate ${shoutPackage.manifest.name} was handed over as built, and it is of the package the proof is for`,
    toolStartCount: 0,
  },
  {
    title: 'before the tool starts, for a file of another hash than its own',
    projectName: 'honest',
    collectCrate: async ({ honest }) =>
    {
      const builtCrate = await collectBuiltCrate(greetingPackage.manifest, [honest.madeCratesFolderPath]);

      return {
        ...builtCrate,
        fileIntegrities: {
          ...builtCrate.fileIntegrities,
          [greetingTypingFileName]: computeIntegrity(Buffer.from('another file')),
        },
      };
    },
    causeText:
      `the file ${greetingTypingFileName} of the built crate ${greetingPackage.manifest.name} with the integrity`,
    toolStartCount: 0,
  },
];

type TakingCase = {
  title: string;
  dependencyVersions: PublishedVersion[];
  loadRoot: () => Promise<PackedPackage>;
  // Of the root.
  programNames: string[];
};

const takingCases: TakingCase[] = [
  {
    title: 'a library with a program over rattlebell__hex',
    dependencyVersions: [hexVersion],
    loadRoot: () => Promise.resolve(buildDumpPackage()),
    programNames: ['dump'],
  },
  {
    title: 'rattlebell__tracing over its four dependencies',
    dependencyVersions: tracingDependencyVersions,
    loadRoot: () => loadPublishedPackage(tracingVersion),
    programNames: [],
  },
];

const buildProvedAnswer = (assumed: { isComplete: boolean; }): CheckAnswer =>
{
  return { state: 'accepted', cause: { kind: 'proved', assumed: { functionNames: [], ...assumed } } };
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
        const { report, toolStartCount } = await proveSpecJob({
          toolchain: toolchain,
          packages: packSamplePackages(sampleLibraryPackages[undecidedCase.projectName]),
          builtCrates: [await undecidedCase.collectCrate(sampleProofs)],
        });

        expect({ ...report, toolStartCount: toolStartCount }).toEqual({
          answer: {
            state: 'undecided',
            cause: { kind: 'no-verdict', message: expect.stringContaining(undecidedCase.causeText) as unknown },
          },
          programs: [],
          // The tool names each crate it takes before the verdict refuses the program.
          takenCrates: undecidedCase.toolStartCount === 0
            ? []
            : [{ name: greetingPackage.manifest.name, version: greetingPackage.manifest.version }],
          toolStartCount: undecidedCase.toolStartCount,
        });
      });
    }
  });

  for (const { title, dependencyVersions, loadRoot, programNames } of takingCases)
  {
    it(`answers for ${title} as the full proof does, from the crates that proof made`, {
      timeout: 2 * PROOF_TIMEOUT_MS,
    }, async () =>
    {
      const packages = [...await Promise.all(dependencyVersions.map(loadPublishedPackage)), await loadRoot()];
      const fullRun = await proveSpecJob({ toolchain: toolchain, packages: packages, builtCrates: [] });
      const builtCrates = await Promise.all(
        dependencyVersions.map((version) => collectBuiltCrate(version, [fullRun.madeCratesFolderPath])),
      );
      const takingRun = await proveSpecJob({ toolchain: toolchain, packages: packages, builtCrates: builtCrates });

      process.stdout.write(
        `${title}: ${fullRun.seconds} s for the full proof, ${takingRun.seconds} s with the crates taken\n`,
      );

      expect(fullRun.report).toMatchObject({ answer: buildProvedAnswer({ isComplete: true }), takenCrates: [] });
      expect(fullRun.report.programs.map((program) => program.name)).toEqual(programNames);
      expect(takingRun.report).toEqual({
        answer: buildProvedAnswer({ isComplete: false }),
        programs: fullRun.report.programs,
        takenCrates: dependencyVersions.map(({ name, version }) => ({ name: name, version: version })),
      });
    });
  }
});
