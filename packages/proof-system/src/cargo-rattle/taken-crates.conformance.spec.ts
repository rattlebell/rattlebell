import type { AssumedFunctions } from '@rattlebell/contract/checks';
import type { InternalCrateName } from '@rattlebell/contract/names';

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
import { crateNameSchema, internalCrateNameSchema } from '@rattlebell/contract/names';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  collectBuiltCrate,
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
  greetingWithForeignFunctionsPackage,
  greetingWithMacroForeignFunctionPackage,
  shoutName,
  shoutPackage,
  shoutWithForeignFunctionPackage,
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
    toolProject: toolProject,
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

type AssumingCase = {
  title: string;
  greetingPackage: SamplePackage;
  // The crates of it that a package above it reaches.
  internalCrateNames: InternalCrateName[];
  // What the proof of acme__greeting alone names, as an entry of that package holds it.
  ownAssumed: AssumedFunctions;
  // What a proof of a package above it names of it.
  assumedAbove: AssumedFunctions;
};

const assumingCases: AssumingCase[] = [
  {
    title: 'functions of another language in two packages, an internal crate, and crates no package above reaches',
    greetingPackage: greetingWithForeignFunctionsPackage,
    internalCrateNames: [internalCrateNameSchema.parse('acme__greeting___tone')],
    ownAssumed: {
      functionNames: [
        'acme__greeting::getppid',
        'acme__greeting___spare::geteuid',
        'acme__greeting___tone::getuid',
        'serve::getgid',
      ],
      isComplete: true,
    },
    assumedAbove: { functionNames: ['acme__greeting::getppid', 'acme__greeting___tone::getuid'], isComplete: true },
  },
  {
    title: 'a function that a macro writes, so no list of it is whole',
    greetingPackage: greetingWithMacroForeignFunctionPackage,
    internalCrateNames: [],
    ownAssumed: { functionNames: ['acme__greeting::getppid'], isComplete: false },
    assumedAbove: { functionNames: ['acme__greeting::getppid'], isComplete: false },
  },
];

// The names as a set, since a function that only the scan of the tool sees may stand at another place.
const sortAssumed = (assumed: AssumedFunctions): AssumedFunctions =>
{
  return { ...assumed, functionNames: assumed.functionNames.toSorted() };
};

const listAssumed = (proof: SampleProof): Record<string, AssumedFunctions | null> =>
{
  return Object.fromEntries(proof.outcome.crates.map(({ name, answer }) =>
  {
    return [name, answer.state === 'accepted' ? sortAssumed(answer.cause.assumed) : null];
  }));
};

const listProgramIntegrities = (proof: SampleProof): Record<string, string> =>
{
  return Object.fromEntries(proof.outcome.programs.map((program) => [program.name, program.integrity]));
};

describe.runIf(releaseFolderPath !== undefined)('proveProject with a release, over the crates of accepted proofs', () =>
{
  let toolchain: InstalledProofToolchain;

  beforeAll(async () =>
  {
    ({ toolchain } = await loadReleaseToolchain());
  });

  const prove = async (packages: SamplePackage[], builtCrates: BuiltCrate[] = []): Promise<SampleProof> =>
  {
    return proveSamplePackages({
      folderPath: await createTemporaryFolder(),
      packages: packages,
      toolchain: toolchain,
      builtCrates: builtCrates,
    });
  };

  for (const assumingCase of assumingCases)
  {
    it(`names ${assumingCase.title}, at two levels as the full proofs do`, {
      timeout: SAMPLE_PROOFS_TIMEOUT_MS,
    }, async () =>
    {
      const greeting = assumingCase.greetingPackage;
      const greetingProof = await prove([greeting]);

      expect(listAssumed(greetingProof)).toEqual({ [greetingName]: assumingCase.ownAssumed });

      const greetingCrates = [
        ...await Promise.all(assumingCase.internalCrateNames.map((internalCrateName) =>
        {
          return collectBuiltCrate({
            manifest: greeting.manifest,
            internalCrateName: internalCrateName,
            proofs: [greetingProof],
          });
        })),
        await collectBuiltCrate({ manifest: greeting.manifest, proofs: [greetingProof] }),
      ];
      const shoutAssumed = {
        functionNames: [...assumingCase.assumedAbove.functionNames, 'acme__shout::getpid'],
        isComplete: assumingCase.assumedAbove.isComplete,
      };
      const shoutPackages = [greeting, shoutWithForeignFunctionPackage];
      const fullShoutProof = await prove(shoutPackages);
      const shoutProof = await prove(shoutPackages, greetingCrates);

      expect(listAssumed(fullShoutProof)).toEqual({
        [greetingName]: assumingCase.assumedAbove,
        [shoutName]: shoutAssumed,
      });
      expect(listAssumed(shoutProof)).toEqual(listAssumed(fullShoutProof));

      const shoutCrate = await collectBuiltCrate({
        manifest: shoutWithForeignFunctionPackage.manifest,
        proofs: [shoutProof],
      });
      const appPackages = [...shoutPackages, appPackage];
      const fullAppProof = await prove(appPackages);
      const appProof = await prove(appPackages, [...greetingCrates, shoutCrate]);

      expect(listAssumed(fullAppProof)).toEqual({
        [greetingName]: assumingCase.assumedAbove,
        [shoutName]: shoutAssumed,
        [appName]: shoutAssumed,
      });
      expect(listAssumed(appProof)).toEqual(listAssumed(fullAppProof));
      expect(Object.keys(listProgramIntegrities(appProof))).toEqual(['app']);
      expect(listProgramIntegrities(appProof)).toEqual(listProgramIntegrities(fullAppProof));
    });
  }

  it('names a list that may lack some where that of a taken package may', { timeout: TAKING_TIMEOUT_MS }, async () =>
  {
    const greetingProof = await prove([greetingPackage]);
    const builtCrate = await collectBuiltCrate({ manifest: greetingPackage.manifest, proofs: [greetingProof] });

    expect(builtCrate.assumed).toEqual({ functionNames: [], isComplete: true });

    const proof = await prove([greetingPackage, shoutPackage], [
      { ...builtCrate, assumed: { functionNames: [], isComplete: false } },
    ]);
    const assumed = { functionNames: [], isComplete: false };

    expect(listAssumed(proof)).toEqual({ [greetingName]: assumed, [shoutName]: assumed });
  });
});
