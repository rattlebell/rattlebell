import type { SampleProjectName, SampleProof, SampleProofNames } from '../built-crates.fixtures.ts';
import type { BuiltCrate, InstalledProofToolchain } from '../proof-system.ts';
import type { SamplePackage } from './sample-packages.fixtures.ts';

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { runChildProcess } from '@rattlebell/child-process/child-process';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { crateNameSchema } from '@rattlebell/contract/names';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  collectSampleCrate,
  crateTakerPath,
  loadBuiltFile,
  proveSamplePackages,
  proveSampleProjects,
  putBuiltFile,
  sampleLibraryPackages,
} from '../built-crates.fixtures.ts';
import { cargoRattleIdentity } from '../cargo-rattle.ts';
import { loadReleaseToolchain, releaseFolderPath, releasePythonPath } from '../release.fixtures.ts';
import {
  buildTakeOrders,
  CRATE_TAKING_TOOL_FILE_NAME,
  listBuiltFileNames,
  TAKE_ORDERS_FILE_NAME,
} from './built-crates.ts';
import { writeToolProject } from './project-folder.ts';
import { PROVED_PROGRAMS_PATH } from './proof-record.ts';
import { buildProveReportReader } from './prove-report.ts';
import {
  appName,
  appPackage,
  buildGreetingPackage,
  greetingName,
  greetingPackage,
} from './sample-packages.fixtures.ts';
import { buildSpecHost, createSampleRun } from './sample-runs.fixtures.ts';
import { getToolFolders, getToolPlaces, joinToolPath } from './tool-places.ts';
import { buildProofToolProject } from './tool-project.ts';
import { runReportingTool, startNativeTool } from './tool-run.ts';

const TAKING_TIMEOUT_MS = 5 * 60 * 1000;
const SAMPLE_PROOFS_TIMEOUT_MS = 15 * 60 * 1000;

const REFUSED_EXIT_CODE = 101;
const STEP_FAILED_PATTERN = /^error: the (?<step>.+) failed, so nothing is proved$/u;

type TakingRun = {
  exitCode: number | null;
  // The step that ended the run, such as "verdict of `proof_root`"; null for a run that no step ended.
  failedStep: string | null;
  takenCrateNames: string[];
  // Where the tool leaves the programs it proved.
  programsFolderPath: string;
};

// Runs take-crates.py over the packages as the adapter starts it, with orders that name the files the crate has.
const takeBuiltCrate = async (params: {
  toolchain: InstalledProofToolchain;
  packages: SamplePackage[];
  builtCrate: BuiltCrate;
}): Promise<TakingRun> =>
{
  const run = await createSampleRun({
    packages: params.packages,
    toolchain: params.toolchain,
    buildMode: 'development',
    timeoutSeconds: null,
  });
  const host = buildSpecHost({
    pythonPath: releasePythonPath,
    pathVariable: join(run.workFolderPath, 'no-programs'),
    crateTakerPath: crateTakerPath,
    startTool: startNativeTool,
  });
  const toolProject = buildProofToolProject(run.project);
  const folders = getToolFolders(run.workFolderPath, join);
  const places = getToolPlaces(host, run);
  const written = await writeToolProject({
    toolProject: toolProject,
    folders: folders,
    basis: { compilerIntegrity: run.toolchain.integrities.compilerIntegrity, proofSystem: cargoRattleIdentity },
  });

  if (!written.success)
  {
    throw new Error(`The project could not be written: ${written.error.message}`);
  }

  const orders = buildTakeOrders({
    toolPath: joinToolPath(places.toolchainFolderPath, CRATE_TAKING_TOOL_FILE_NAME),
    builtCratesFolderPath: places.folders.builtCratesFolderPath,
    builtCrates: [params.builtCrate],
  });
  const ordersFilePath = join(folders.builtCratesFolderPath, TAKE_ORDERS_FILE_NAME);
  const unpackedFolderPath = join(folders.builtCratesFolderPath, params.builtCrate.name);

  // By hand, since the adapter refuses a crate that lacks a file or has one more.
  await mkdir(unpackedFolderPath, { recursive: true });

  for (const fileName of Object.keys(params.builtCrate.files))
  {
    await writeFile(join(unpackedFolderPath, fileName), await loadBuiltFile(params.builtCrate, fileName));
  }

  await writeFile(ordersFilePath, JSON.stringify(orders));

  const proof = await runReportingTool({
    host: host,
    run: run,
    bound: null,
    toolCommand: [crateTakerPath, ordersFilePath],
    toolArguments: ['prove', '--no-unfold', '--no-values'],
    reportLine: () =>
    {
      // The run keeps the lines of errors.
    },
    reader: buildProveReportReader(toolProject),
  });

  if (!proof.success)
  {
    throw new Error(`The tool did not run: ${proof.error.message}`);
  }

  const { end, errorLines, report } = proof.value;

  return {
    exitCode: end.kind === 'exited' ? end.exitCode : null,
    failedStep: STEP_FAILED_PATTERN.exec(errorLines.at(-1) ?? '')?.groups?.['step'] ?? null,
    takenCrateNames: report.findings.takenCrateNames,
    programsFolderPath: join(folders.targetFolderPath, PROVED_PROGRAMS_PATH),
  };
};

// The programs above the crates of a project: the empty one the adapter generates, and one that calls them.
const mainPrograms = [
  { title: 'an empty program', packagesAbove: [], programCrateName: 'proof_root' },
  { title: 'a program that calls it', packagesAbove: [appPackage], programCrateName: appName },
];

type RefusedFiles = {
  title: string;
  // Of the sources, which the files of the first proof fit.
  projectName: SampleProjectName;
  proofNames: SampleProofNames;
};

const refusedFiles: RefusedFiles[] = [
  {
    title: 'the files of a false contract without their typing',
    projectName: 'falseContract',
    proofNames: ['falseContract'],
  },
  {
    title: 'the files of a false contract with the typing of the true one',
    projectName: 'falseContract',
    proofNames: ['falseContract', 'honest'],
  },
  {
    title: 'the files of a crate whose theorem leaves out the module of a false contract',
    projectName: 'falseModule',
    proofNames: ['falseModule'],
  },
];

// The step that ends a run below the calling program where a byte of the file changed.
const failedStepsByFileName: Record<string, string> = {
  'acme__greeting.rti': 'interface of `acme__shout`',
  'acme__greeting.rtc': 'interface of `acme__shout`',
  'acme__greeting.typing': 'verdict of `acme__app`',
  'acme__greeting.contracts': 'contracts of `acme__shout`',
  'acme__greeting.contracts.below': 'contracts of `acme__shout`',
  'acme__greeting.contracts.layouts': 'typing of `acme__shout`',
};

const BYTE_PLACE_SEED = 'a changed byte of ';

// At a place that follows from the seed and the name of the file, so each run changes the same byte.
const changeByte = (fileName: string, bytes: Buffer): Buffer =>
{
  const place = createHash('sha256').update(`${BYTE_PLACE_SEED}${fileName}`).digest().readUInt32BE() % bytes.length;
  const changed = Buffer.from(bytes);

  changed.writeUInt8(bytes.readUInt8(place) ^ 0xff, place);

  return changed;
};

describe.runIf(releaseFolderPath !== undefined)('take-crates.py with a release', () =>
{
  let toolchain: InstalledProofToolchain;
  let sampleProofs: Record<SampleProjectName, SampleProof>;

  beforeAll(async () =>
  {
    const folderPath = await mkdtemp(join(tmpdir(), 'rattlebell-spec-'));

    ({ toolchain } = await loadReleaseToolchain());
    sampleProofs = await proveSampleProjects(folderPath, toolchain);

    return () => rm(folderPath, { recursive: true, force: true });
  }, SAMPLE_PROOFS_TIMEOUT_MS);

  const collectGreeting = (...proofNames: SampleProofNames): Promise<BuiltCrate> =>
  {
    return collectSampleCrate({
      sampleProofs: sampleProofs,
      samplePackage: greetingPackage,
      proofNames: proofNames,
    });
  };

  for (const program of mainPrograms)
  {
    it(`accepts ${program.title} above the files of an accepted proof without the records it left beside them`, {
      timeout: TAKING_TIMEOUT_MS,
    }, async () =>
    {
      const recordsFileName = `${greetingName}.contracts.records`;
      const builtCrate = await collectGreeting('honest');
      const run = await takeBuiltCrate({
        toolchain: toolchain,
        packages: [...sampleLibraryPackages.honest, ...program.packagesAbove],
        builtCrate: builtCrate,
      });

      expect(run).toMatchObject({ exitCode: 0, failedStep: null, takenCrateNames: [greetingName] });
      expect(await readdir(join(sampleProofs.honest.madeCratesFolderPath, greetingName))).toContain(recordsFileName);
      expect(Object.keys(builtCrate.files)).not.toContain(recordsFileName);
    });

    for (const files of refusedFiles)
    {
      it(`refuses ${program.title} above ${files.title}, at the verdict of the program`, {
        timeout: TAKING_TIMEOUT_MS,
      }, async () =>
      {
        const run = await takeBuiltCrate({
          toolchain: toolchain,
          packages: [...sampleLibraryPackages[files.projectName], ...program.packagesAbove],
          builtCrate: await collectGreeting(...files.proofNames),
        });

        expect(run).toMatchObject({
          exitCode: REFUSED_EXIT_CODE,
          failedStep: `verdict of \`${program.programCrateName}\``,
          takenCrateNames: [greetingName],
        });
      });
    }
  }

  it('makes the program of the full proof from the sources, whatever bodies stand beside the files', {
    timeout: TAKING_TIMEOUT_MS,
  }, async () =>
  {
    const folderPath = await createTemporaryFolder();
    const otherProof = await proveSamplePackages({
      folderPath: folderPath,
      packages: [buildGreetingPackage(`pub fn greeting_volume() -> u8
    ensures { result ≡ 2 }
{
    2
}
`)],
      toolchain: toolchain,
    });
    const bodiesFileName = `${greetingName}.rtb`;
    const loadBodies = (proof: SampleProof): Promise<Buffer> =>
    {
      return readFile(join(proof.madeCratesFolderPath, greetingName, bodiesFileName));
    };
    const otherBodies = await loadBodies(otherProof);

    expect(otherBodies.equals(await loadBodies(sampleProofs.honest))).toBe(false);

    const run = await takeBuiltCrate({
      toolchain: toolchain,
      packages: [...sampleLibraryPackages.honest, appPackage],
      builtCrate: await putBuiltFile({
        builtCrate: await collectGreeting('honest'),
        fileName: bodiesFileName,
        bytes: otherBodies,
      }),
    });

    expect(run).toMatchObject({ exitCode: 0, takenCrateNames: [greetingName] });

    const programFilePath = join(run.programsFolderPath, appName);

    expect([computeIntegrity(await readFile(programFilePath))]).toEqual(
      sampleProofs.honest.outcome.programs.map((program) => program.integrity),
    );
    expect(
      await runChildProcess({
        command: [programFilePath],
        folderPath: folderPath,
        env: {},
        onLine: () =>
        {
          // The program answers by its exit code.
        },
        timeout: null,
      }),
    ).toEqual({ kind: 'exited', exitCode: 10 });
  });

  it.each(listBuiltFileNames(crateNameSchema.parse(greetingName)))(
    'refuses a changed byte in %s',
    { timeout: TAKING_TIMEOUT_MS },
    async (fileName) =>
    {
      const builtCrate = await collectGreeting('honest');
      const run = await takeBuiltCrate({
        toolchain: toolchain,
        packages: [...sampleLibraryPackages.honest, appPackage],
        builtCrate: await putBuiltFile({
          builtCrate: builtCrate,
          fileName: fileName,
          bytes: changeByte(fileName, await loadBuiltFile(builtCrate, fileName)),
        }),
      });

      expect(run).toMatchObject({
        exitCode: REFUSED_EXIT_CODE,
        failedStep: failedStepsByFileName[fileName],
        takenCrateNames: [greetingName],
      });
    },
  );
});
