import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckResultDocument } from '@rattlebell/contract/checks';
import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type {
  AnswerSpecFile,
  SpecFileRequest,
  SpecHandedEntry,
  SpecSignedFiles,
} from './artifact-entry/handed-entries.fixtures.ts';
import type { CheckEntryPlans } from './artifact-entry/plan-check-entry.ts';
import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { CheckerEnvironment } from './checker/environment.ts';
import type { CheckerLog, CheckerLogEvent, CheckerLogFacts } from './checker/log.ts';
import type { CheckerUser } from './checker/user.ts';
import type { SpecSavedObject } from './platform-check-storage.fixtures.ts';
import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { SpecArtifactTexts } from './proof-folder.fixtures.ts';
import type { ProverJob } from './prover-job.ts';
import type { PlatformCheckRunEnd } from './run-platform-check.ts';

import assert from 'node:assert/strict';
import { chmod, chown, mkdir, mkdtempDisposable, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { CHECK_ASSIGNMENT_FORMAT_VERSION } from '@rattlebell/contract/check-assignment';
import { checkResultDocumentSchema } from '@rattlebell/contract/checks';
import { buildJsonAnswer, createFakeRegistry } from '@rattlebell/contract/client.fixtures';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';
import { cargoRattleIdentity } from '@rattlebell/proof-system/cargo-rattle';

import {
  buildSpecHandedEntry,
  buildSpecSignedUrl,
  createSpecFileHost,
  specAddressParts,
} from './artifact-entry/handed-entries.fixtures.ts';
import { planCheckEntries } from './artifact-entry/plan-check-entry.ts';
import { createCheckLog } from './check/command.ts';
import {
  acceptedAnswer,
  buildParserPackages,
  buildSpecPackageDocument,
  checkerEnvironmentVariables,
  checkIdentity,
  textName,
} from './checked-packages.fixtures.ts';
import { parseCheckerEnvironment } from './checker/environment.ts';
import { buildCheckerHomePaths, CHECKER_USER_NAME, endCheckerUserProcesses } from './checker/user.ts';
import { createSpecObjectStorage } from './platform-check-storage.fixtures.ts';
import { buildSpecArtifactTexts, saveSpecArtifacts } from './proof-folder.fixtures.ts';
import { buildProofFolderPath, parseCrateList, proverJobSchema } from './prover-job.ts';
import { runPlatformCheck } from './run-platform-check.ts';
import { getSpecToolchain, listedToolchain, toolchainArchives } from './spec-toolchain.fixtures.ts';

export const STARTED_AT_MS = Date.UTC(2026, 11, 21, 9, 0);
export const compilerKey = formatCompilerKey(checkIdentity.compiler);
const specBellVersion = versionSchema.parse('0.9.0');

// The commands this program starts itself again with, each with a folder of its own below that of the fake program.
type SpecCommandName = 'list-crates' | 'prove';

// Stands for this program under one of its commands: in the folder of the command, it keeps what it got, with the job as
// it stood by then. What the spec left for it there, it puts in its place, and it exits with the code the spec left, or
// waits for its timeout where that is null.
const FAKE_PROGRAM_SCRIPT = `command_folder="$1/$2"
shift
id -u > "$command_folder/uid"
id -g > "$command_folder/gid"
env > "$command_folder/env"
cat > "$command_folder/stdin"
printf '%s\\n' "$@" > "$command_folder/arguments"
cat "$2" > "$command_folder/job"
ls -A "$TMPDIR" > "$command_folder/temporary-names"
cat "$command_folder/stderr" >&2
cp -R "$command_folder/work/." "$HOME/work"
cp -R "$command_folder/tmp/." "$TMPDIR"
cat "$command_folder/output"
exit_code="$(cat "$command_folder/exit")"
[ "$exit_code" != null ] || exec sleep 60
exit "$exit_code"
`;

// Stands for the start program of the image, which needs root and Linux: it starts the command where the ids it got are
// the ones it runs as.
const FAKE_START_PROGRAM_SCRIPT = `[ "$1" = "$(id -u)" ] && [ "$2" = "$(id -g)" ] || exit 1
shift 2
exec "$@"
`;

export const runningCheck = {
  ...checkIdentity,
  progress: 'running',
  queuedAt: '2026-12-20T10:00:00.000Z',
  startedAt: '2026-12-21T09:00:00.000Z',
  dependencies: { [textName]: '2.0.1' },
};

type SpecLogEntry = {
  event: CheckerLogEvent;
  facts: CheckerLogFacts;
};

type UserIds = Pick<CheckerUser, 'uid' | 'gid'>;

// A command that ran as the checker user.
type SpecConfinedCommand = UserIds & {
  argumentsText: string;
  stdinText: string;
  // The file its arguments name, as it stood when the command started, and what the schema read from it.
  jobText: string;
  job: ProverJob;
  // Its environment as env prints it, and the names of the variables in it.
  environmentText: string;
  variableNames: string[];
  // What stood in its temporary folder when it started.
  temporaryNames: string[];
  // The file VERSION of the toolchain of the job.
  toolchainVersionText: string;
};

// The prover process runs as the user of the image, whose processes the run ends as a check does.
type SpecProcessesOfImage = {
  kind: 'of-the-image';
  user: CheckerUser;
};

// It runs as the own user, whose processes live on, and the run takes each end as that of their end.
type SpecProcessesOwn = {
  kind: 'own';
  // After the prover process.
  end: ChildProcessOutcome;
  // After the crate list; left out, a clean one.
  endAfterCrateList?: ChildProcessOutcome;
};

type SpecProcesses = SpecProcessesOfImage | SpecProcessesOwn;

const cleanEnd: ChildProcessOutcome = { kind: 'exited', exitCode: 0 };

export type SpecCheckEnd = {
  end: PlatformCheckRunEnd;
  // Each object the storage took, in the order of the saves.
  savedObjects: SpecSavedObject[];
  // The result documents among them.
  savedDocuments: CheckResultDocument[];
  // null where the prover process was not started.
  prover: SpecConfinedCommand | null;
  // null where the crate list was not started.
  crateList: SpecConfinedCommand | null;
  // What stood when the processes of the user were ended the last time; null when they never were.
  atProcessesEnd: { hasProverRun: boolean; hasSavedObject: boolean; } | null;
  // What the home folder of the user held after the run, and each file below it.
  homeFileNames: string[];
  homeFiles: SpecHomeFile[];
  // The keys the check asked the bucket of the registry for.
  bucketKeys: string[];
  // Of the signed addresses, that of the assignment first.
  fileRequests: SpecFileRequest[];
  logEntries: SpecLogEntry[];
};

type SpecHomeFile = {
  path: string;
  bytes: Buffer;
};

// A package of the crate list by its name, with the names each of its crates depends on.
export type SpecPackageCrates = [name: string, crates: Record<string, string[]>];

// The one line the crate list prints.
export const buildCrateListLine = (...packages: SpecPackageCrates[]): string =>
{
  return JSON.stringify({
    packages: packages.map(([name, crates]) =>
    {
      const entries = Object.entries(crates).map(([crateName, dependencyNames]) =>
      {
        return { name: crateName, dependencyNames: dependencyNames };
      });

      return { name: name, crates: entries };
    }),
  });
};

// What the fake program and the end of a check do, whatever registry the check reads.
export type SpecCheckParams = {
  // Left out, those of the own user with a clean end.
  processes?: SpecProcesses;
  // Starts a real program in the place of the fake one, so the check starts now, by the clock that program reads. The
  // run then answers neither its crate list nor its prover, and never calls onProcessesEnd.
  programCommand?: string[];
  // The answer the prover process prints.
  answer?: unknown;
  // What it prints beside its answer.
  outputFields?: Record<string, unknown>;
  // The line it writes to stderr.
  stderrLine?: string;
  // The programs it leaves in the work folder, each text by its name.
  programTexts?: Record<string, string>;
  // null for a prover process that runs until its timeout.
  exitCode?: number | null;
  // Whether the check asks for an artifact entry; left out, it does not.
  savesArtifacts?: boolean;
  // The lines the crate list prints; left out, one with the main crate of each package of the check.
  crateListLines?: string[];
  crateListExitCode?: number;
  // The files the prover process leaves in the folder of each built crate, each text by its kind and the name of its
  // crate; left out, those of the main crate of each package for a check that asks for an entry.
  artifactTexts?: SpecArtifactTexts;
  timeoutSeconds?: number;
  // Stands before the bucket of the registry; null for an object the bucket answers.
  loadRegistryObject?: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad> | null;
  // Answers why the storage does not take the object of a path; null for one it takes.
  refuseSave?: (path: string) => string | null;
  // Runs at the moment the processes of the user end after the prover process, with the folder that process left its
  // programs in and what takes a line the end writes to stderr.
  onProcessesEnd?: (programsFolderPath: string, onStderrLine: (line: string) => void) => Promise<void>;
  // Left out for a check that is handed no assignment.
  assignment?: SpecAssignment;
  // Whether the tool of the toolchain takes built crates; left out, it does.
  canTakeBuiltCrates?: BellResult<boolean>;
  // Left out, the clock stands at the start of the check, which is STARTED_AT_MS for the fake program.
  now?: () => number;
};

// What a check is handed: its run, and the entry of every package below the version, each by its name.
export type SpecAssignment = {
  runChanges?: Record<string, unknown>;
  // Changes an entry, or leaves it out with null.
  changeEntry?: (entry: SpecHandedEntry, plan: ArtifactEntryPlan) => SpecHandedEntry | null;
  // Stands for the whole text of the assignment.
  text?: string;
  answerFile?: AnswerSpecFile;
};

export const specAssignmentUrl = buildSpecSignedUrl('assignment.json');

export const buildReportedProgram = (name: string, text: string): { name: string; integrity: string; } =>
{
  return { name: name, integrity: computeIntegrity(Buffer.from(text)) };
};

const buildSpecEnvironment = (params: {
  registryUrl: string;
  readToken: string | null;
  timeoutSeconds: number;
  savesArtifacts: boolean;
  // null for a check that is handed no assignment.
  assignmentBytes: Buffer | null;
}): CheckerEnvironment =>
{
  const environment = parseCheckerEnvironment({
    ...checkerEnvironmentVariables,
    PLATFORM_CHECK_REGISTRY_URL: params.registryUrl,
    PLATFORM_CHECK_TIMEOUT_SECONDS: String(params.timeoutSeconds),
    PLATFORM_CHECK_READ_TOKEN: params.readToken ?? undefined,
    PLATFORM_CHECK_SAVE_ARTIFACTS: params.savesArtifacts ? 'true' : undefined,
    PLATFORM_CHECK_ASSIGNMENT_URL: params.assignmentBytes === null ? undefined : specAssignmentUrl,
    PLATFORM_CHECK_ASSIGNMENT_INTEGRITY: params.assignmentBytes === null
      ? undefined
      : computeIntegrity(params.assignmentBytes),
  });

  if (!environment.success)
  {
    throw new Error(`The spec environment is invalid: ${environment.variableNames.join(', ')}.`);
  }

  return environment.value;
};

const buildRegistryObjects = (checkedPackages: CheckedPackage[]): Map<string, Buffer> =>
{
  const { build, proofKit } = getCompilerArchives(listedToolchain);
  const archives = proofKit === null ? [build] : [build, proofKit];

  return new Map([
    ...checkedPackages.map((entry) => [buildTarballKey(entry.name, entry.version), entry.tarball] as const),
    ...archives.map((archive) => [buildCompilerArchiveKey(archive), toolchainArchives[archive.kind]] as const),
  ]);
};

const getOwnIds = (): UserIds =>
{
  if (process.getuid === undefined || process.getgid === undefined)
  {
    throw new Error('The spec runs on a POSIX system, which has user ids.');
  }

  return { uid: process.getuid(), gid: process.getgid() };
};

const buildOwnUser = (home: string): CheckerUser =>
{
  return {
    ...getOwnIds(),
    name: CHECKER_USER_NAME,
    home: home,
    // The shell takes the word after the script as $0, so the ids are $1 and $2.
    startCommand: ['/bin/sh', '-c', FAKE_START_PROGRAM_SCRIPT, 'start'],
  };
};

const getCommandFolderPath = (programFolderPath: string, commandName: SpecCommandName): string =>
{
  return join(programFolderPath, commandName);
};

const hasCommandRun = async (programFolderPath: string, commandName: SpecCommandName): Promise<boolean> =>
{
  return (await readdir(getCommandFolderPath(programFolderPath, commandName))).includes('arguments');
};

type SpecCommandFolder = {
  workFolderPath: string;
  temporaryFolderPath: string;
};

// Leaves in the folder of a command what the fake program puts in its place, and answers its two folders of files.
const createCommandFolder = async (params: {
  programFolderPath: string;
  commandName: SpecCommandName;
  user: CheckerUser;
  outputLines: string[];
  stderrLine: string;
  exitCode: number | null;
}): Promise<SpecCommandFolder> =>
{
  const folderPath = getCommandFolderPath(params.programFolderPath, params.commandName);
  const workFolderPath = join(folderPath, 'work');
  const temporaryFolderPath = join(folderPath, 'tmp');

  await mkdir(workFolderPath, { recursive: true });
  await mkdir(temporaryFolderPath);
  await chown(folderPath, params.user.uid, params.user.gid);
  await writeFile(join(folderPath, 'output'), params.outputLines.map((line) => `${line}\n`).join(''));
  await writeFile(join(folderPath, 'stderr'), `${params.stderrLine}\n`);
  await writeFile(join(folderPath, 'exit'), String(params.exitCode));

  return { workFolderPath: workFolderPath, temporaryFolderPath: temporaryFolderPath };
};

const createProverWork = async (params: {
  workFolderPath: string;
  programTexts: Record<string, string>;
  artifactTexts: SpecArtifactTexts;
}): Promise<void> =>
{
  await mkdir(join(params.workFolderPath, 'programs'));

  for (const [name, text] of Object.entries(params.programTexts))
  {
    await writeFile(join(params.workFolderPath, 'programs', name), text);
  }

  await saveSpecArtifacts(buildProofFolderPath(params), params.artifactTexts);
};

const buildBucketObjectLoad = (objects: Map<string, Buffer>, key: string): RegistryObjectLoad =>
{
  const bytes = objects.get(key);

  return bytes === undefined
    ? { success: false, error: 'NoSuchKey' }
    : { success: true, value: Readable.from([bytes]) };
};

const loadFilesBelow = async (folderPath: string): Promise<SpecHomeFile[]> =>
{
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

  return Promise.all(paths.map(async (path) =>
  {
    return { path: path, bytes: await readFile(path) };
  }));
};

const listVariableNames = (environmentText: string): string[] =>
{
  // The shell sets these itself.
  const shellNames = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

  return environmentText.split('\n')
    .map((line) => line.split('=')[0] ?? '')
    .filter((name) => name !== '' && !shellNames.has(name))
    .toSorted();
};

const loadConfinedCommand = async (
  programFolderPath: string,
  commandName: SpecCommandName,
): Promise<SpecConfinedCommand | null> =>
{
  if (!await hasCommandRun(programFolderPath, commandName))
  {
    return null;
  }

  const folderPath = getCommandFolderPath(programFolderPath, commandName);
  const argumentsText = await readFile(join(folderPath, 'arguments'), 'utf8');

  assert.equal(argumentsText.split('\n')[0], commandName);

  const jobText = await readFile(join(folderPath, 'job'), 'utf8');
  const job = proverJobSchema.parse(JSON.parse(jobText));
  const environmentText = await readFile(join(folderPath, 'env'), 'utf8');

  return {
    uid: Number(await readFile(join(folderPath, 'uid'), 'utf8')),
    gid: Number(await readFile(join(folderPath, 'gid'), 'utf8')),
    argumentsText: argumentsText,
    stdinText: await readFile(join(folderPath, 'stdin'), 'utf8'),
    jobText: jobText,
    job: job,
    environmentText: environmentText,
    variableNames: listVariableNames(environmentText),
    temporaryNames: (await readFile(join(folderPath, 'temporary-names'), 'utf8')).split('\n').slice(0, -1),
    toolchainVersionText: await readFile(join(job.toolchain.folderPath, 'VERSION'), 'utf8'),
  };
};

const buildMainCrateListLine = (checkedPackages: CheckedPackage[]): string =>
{
  const packages = checkedPackages.toReversed().map((entry): SpecPackageCrates =>
  {
    return [entry.name, { [entry.name]: Object.keys(entry.dependencies) }];
  });

  return buildCrateListLine(...packages);
};

// Each object a run saved before its result document, with its text.
export const listSavedTexts = (run: SpecCheckEnd): { path: string; text: string; }[] =>
{
  const documentIndex = run.savedObjects.findIndex((object) => object.path === 'result.json');

  return run.savedObjects
    .slice(0, documentIndex === -1 ? undefined : documentIndex)
    .map((object) => ({ path: object.path, text: object.bytes.toString('utf8') }));
};

// The crates of the entries the prover process was handed.
export const listBuiltCrateNames = (run: SpecCheckEnd): string[] =>
{
  return run.prover?.job.builtCrates.map((crate) => crate.name) ?? [];
};

export const listFactsOf = (run: SpecCheckEnd, event: CheckerLogEvent): CheckerLogFacts[] =>
{
  return run.logEntries.filter((entry) => entry.event === event).map((entry) => entry.facts);
};

// As the runner plans them, so a handed entry fits unless a spec changes it.
const planSpecEntries = (checkedPackages: CheckedPackage[], crateListLine: string): CheckEntryPlans =>
{
  const crateList = parseCrateList(crateListLine);

  assert.ok(crateList.success);

  const plans = planCheckEntries({
    crateList: crateList.value,
    versions: checkedPackages,
    rootName: checkIdentity.name,
    compiler: checkIdentity.compiler,
    provenance: {
      ...getSpecToolchain().integrities,
      proofSystem: cargoRattleIdentity,
      bellVersion: specBellVersion,
    },
  });

  assert.ok(plans.success);

  return plans.value;
};

// The dependencies of the run of a check, whose own package stands first.
export const listVersionsBelow = (checkedPackages: CheckedPackage[]): Record<string, string> =>
{
  return Object.fromEntries(checkedPackages.slice(1).map((entry) => [entry.name, entry.version]));
};

// The assignment and every file behind it, each by its signed address.
const buildSpecAssignmentFiles = (params: {
  assignment: SpecAssignment;
  packages: CheckedPackage[];
  crateListLine: string;
}): SpecSignedFiles =>
{
  const entries: Record<string, unknown> = {};
  const files: SpecSignedFiles = new Map();

  for (const plan of planSpecEntries(params.packages, params.crateListLine).below)
  {
    const built = buildSpecHandedEntry(plan);
    const entry = params.assignment.changeEntry === undefined ? built : params.assignment.changeEntry(built, plan);

    if (entry !== null)
    {
      entries[plan.inputs.name] = entry.handed;

      for (const [url, bytes] of entry.files)
      {
        files.set(url, bytes);
      }
    }
  }

  const assignment = {
    formatVersion: CHECK_ASSIGNMENT_FORMAT_VERSION,
    run: { ...runningCheck, dependencies: listVersionsBelow(params.packages), ...params.assignment.runChanges },
    entries: entries,
  };

  files.set(specAssignmentUrl, Buffer.from(params.assignment.text ?? JSON.stringify(assignment)));

  return files;
};

type SpecPlace = {
  place: string;
  bytes: Buffer;
};

const listCommandPlaces = (processText: string, command: SpecConfinedCommand | null): SpecPlace[] =>
{
  return command === null ? [] : [
    { place: `the environment of ${processText}`, bytes: Buffer.from(command.environmentText) },
    { place: `the arguments of ${processText}`, bytes: Buffer.from(command.argumentsText) },
    { place: `the stdin of ${processText}`, bytes: Buffer.from(command.stdinText) },
    { place: `the job of ${processText}`, bytes: Buffer.from(command.jobText) },
  ];
};

// What a process that reads the packages gets of the runner.
const listConfinedPlaces = (run: SpecCheckEnd): SpecPlace[] =>
{
  return [
    ...listCommandPlaces('the crate list', run.crateList),
    ...listCommandPlaces('the prover process', run.prover),
    ...run.homeFiles.map((file) => ({ place: file.path, bytes: file.bytes })),
  ];
};

// What opens or places a file reaches neither the log nor a document, and no process that reads a package.
const assertSecretsKept = (run: SpecCheckEnd, secretTexts: string[]): void =>
{
  const places = [
    { place: 'the log', bytes: Buffer.from(JSON.stringify(run.logEntries)) },
    { place: 'the documents', bytes: Buffer.from(JSON.stringify(run.savedDocuments)) },
    ...listConfinedPlaces(run),
  ];

  for (const secretText of secretTexts)
  {
    assert.deepEqual(places.filter(({ bytes }) => bytes.includes(secretText)).map(({ place }) => place), []);
  }
};

// Runs a check whose confined commands are a script, against the registry the spec names. It loads without vitest, since
// the image runs it too, so its folders go with the run and not with a test. Every run is held to assertSecretsKept.
export const runSpecCheckAgainst = async (
  params: SpecCheckParams & {
    registryUrl: string;
    fetch: typeof fetch;
    // Beside the parts of the signed addresses of an assignment.
    secretTexts: string[];
    // null for a check of a public package.
    readToken: string | null;
    // Those whose tarballs the bucket of the registry holds, the one under check first, and each before those it depends
    // on.
    packages: CheckedPackage[];
  },
): Promise<SpecCheckEnd> =>
{
  const folderPathPrefix = join(tmpdir(), 'rattlebell-checker-spec-');
  await using programFolder = await mkdtempDisposable(folderPathPrefix);
  await using homeFolder = await mkdtempDisposable(folderPathPrefix);
  await using toolchainsFolder = await mkdtempDisposable(folderPathPrefix);
  const programPath = join(programFolder.path, 'program.sh');
  const processes: SpecProcesses = params.processes ?? { kind: 'own', end: cleanEnd };
  const checkerUser: CheckerUser = processes.kind === 'of-the-image'
    ? { ...processes.user, home: homeFolder.path }
    : buildOwnUser(homeFolder.path);

  await chown(programFolder.path, checkerUser.uid, checkerUser.gid);
  // As in the image: both belong to the runner, and the user only enters them.
  await chmod(homeFolder.path, 0o755);
  await chmod(toolchainsFolder.path, 0o755);
  await writeFile(programPath, FAKE_PROGRAM_SCRIPT);

  const savesArtifacts = params.savesArtifacts ?? false;
  const packageNames = params.packages.map((entry) => entry.name);
  const crateListLines = params.crateListLines ?? [buildMainCrateListLine(params.packages)];
  const output = {
    answer: params.answer ?? acceptedAnswer,
    programs: [],
    isBuiltCrateMismatch: false,
    ...params.outputFields,
  };
  const proverFolder = await createCommandFolder({
    programFolderPath: programFolder.path,
    commandName: 'prove',
    user: checkerUser,
    outputLines: [JSON.stringify(output)],
    stderrLine: params.stderrLine ?? 'a line of the tool',
    exitCode: params.exitCode === undefined ? 0 : params.exitCode,
  });

  await createProverWork({
    workFolderPath: proverFolder.workFolderPath,
    programTexts: params.programTexts ?? {},
    artifactTexts: params.artifactTexts
      ?? (savesArtifacts ? buildSpecArtifactTexts(packageNames, requiredArtifactKinds.proof) : {}),
  });

  const crateListFolder = await createCommandFolder({
    programFolderPath: programFolder.path,
    commandName: 'list-crates',
    user: checkerUser,
    outputLines: crateListLines,
    stderrLine: 'a line of the crate list',
    exitCode: params.crateListExitCode ?? 0,
  });

  await writeFile(join(crateListFolder.temporaryFolderPath, 'unpacked'), 'what the crate list unpacked');

  const { saveObject, savedObjects } = createSpecObjectStorage(params.refuseSave);
  let atProcessesEnd: SpecCheckEnd['atProcessesEnd'] = null;
  const registryObjects = buildRegistryObjects(params.packages);
  const bucketKeys: string[] = [];
  const logEntries: SpecLogEntry[] = [];
  const recordLogEntry: CheckerLog = (event, facts) =>
  {
    logEntries.push({ event: event, facts: facts });
  };

  const signedFiles: SpecSignedFiles = params.assignment === undefined
    ? new Map<string, Buffer>()
    : buildSpecAssignmentFiles({
      assignment: params.assignment,
      packages: params.packages,
      crateListLine: crateListLines[0] ?? '',
    });
  const environment = buildSpecEnvironment({
    registryUrl: params.registryUrl,
    readToken: params.readToken,
    timeoutSeconds: params.timeoutSeconds ?? 3600,
    savesArtifacts: savesArtifacts,
    assignmentBytes: signedFiles.get(specAssignmentUrl) ?? null,
  });
  const fileHost = createSpecFileHost({
    files: signedFiles,
    fetchOther: params.fetch,
    answerFile: params.assignment?.answerFile,
  });

  const startedAtMs = params.programCommand === undefined ? STARTED_AT_MS : Date.now();

  const end = await runPlatformCheck({
    environment: environment,
    startedAtMs: startedAtMs,
    storage: {
      loadRegistryObject: (key, signal) =>
      {
        bucketKeys.push(key);

        return params.loadRegistryObject?.(key, signal) ?? Promise.resolve(buildBucketObjectLoad(registryObjects, key));
      },
      saveObject: saveObject,
    },
    fetch: fileHost.fetch,
    checkerUser: checkerUser,
    pathVariable: process.env['PATH'] ?? '/usr/bin:/bin',
    programCommand: params.programCommand ?? ['/bin/sh', programPath, programFolder.path],
    toolchainsFolderPath: toolchainsFolder.path,
    bellVersion: specBellVersion,
    canTakeBuiltCrates: () => Promise.resolve(params.canTakeBuiltCrates ?? { success: true, value: true }),
    endCheckerProcesses: async (onStderrLine) =>
    {
      const hasProverRun = await hasCommandRun(programFolder.path, 'prove');

      atProcessesEnd = { hasProverRun: hasProverRun, hasSavedObject: savedObjects.length > 0 };

      if (hasProverRun)
      {
        await params.onProcessesEnd?.(
          join(buildCheckerHomePaths(homeFolder.path).workFolderPath, 'programs'),
          onStderrLine,
        );
      }

      if (processes.kind === 'of-the-image')
      {
        return endCheckerUserProcesses(checkerUser, onStderrLine);
      }

      return hasProverRun ? processes.end : processes.endAfterCrateList ?? cleanEnd;
    },
    now: params.now ?? (() => startedAtMs),
    log: createCheckLog(environment.memberAccess, recordLogEntry),
  });

  const run: SpecCheckEnd = {
    end: end,
    savedObjects: savedObjects,
    savedDocuments: savedObjects
      .filter((object) => object.path === 'result.json')
      .map((object) => checkResultDocumentSchema.parse(JSON.parse(object.bytes.toString('utf8')))),
    prover: await loadConfinedCommand(programFolder.path, 'prove'),
    crateList: await loadConfinedCommand(programFolder.path, 'list-crates'),
    atProcessesEnd: atProcessesEnd,
    homeFileNames: await readdir(homeFolder.path),
    homeFiles: await loadFilesBelow(homeFolder.path),
    bucketKeys: bucketKeys,
    fileRequests: fileHost.requests,
    logEntries: logEntries,
  };

  assertSecretsKept(run, [...specAddressParts, ...params.secretTexts]);

  return run;
};

// Runs the check of a public package against a registry that stands in this process.
export const runSpecCheck = async (
  params: SpecCheckParams & {
    // The one under check first; left out, those of buildParserPackages.
    packages?: CheckedPackage[];
    parserTarball?: Buffer;
    toolchainAnswer?: FakeRegistryAnswer;
    checkAnswer?: FakeRegistryAnswer;
    // Of core_text.
    documentAnswer?: FakeRegistryAnswer;
  },
): Promise<SpecCheckEnd & { registryPaths: string[]; }> =>
{
  const parserPackages = buildParserPackages();
  const parserTarball = params.parserTarball ?? parserPackages.parser.tarball;
  const packages = params.packages ?? [
    { ...parserPackages.parser, tarball: parserTarball, integrity: computeIntegrity(parserTarball) },
    parserPackages.text,
  ];
  const registry = createFakeRegistry();

  registry.answerRoute('GET /api/v1/toolchain-list', [
    params.toolchainAnswer ?? buildJsonAnswer(200, { toolchains: [listedToolchain] }),
  ]);
  registry.answerRoute(
    `GET /api/v1/packages/acme__parser/versions/1.4.0/checks/${encodeURIComponent(compilerKey)}`,
    [params.checkAnswer ?? buildJsonAnswer(200, { ...runningCheck, dependencies: listVersionsBelow(packages) })],
  );

  for (const entry of packages)
  {
    const document = buildSpecPackageDocument({ ...entry, sizeBytes: entry.tarball.length });

    registry.answerRoute(`GET /api/v1/packages/${entry.name}/document`, [buildJsonAnswer(200, document)]);
  }

  if (params.documentAnswer !== undefined)
  {
    registry.answerRoute(`GET /api/v1/packages/${textName}/document`, [params.documentAnswer]);
  }

  const run = await runSpecCheckAgainst({
    ...params,
    registryUrl: 'https://registry.example.com',
    fetch: registry.fetch,
    secretTexts: [],
    readToken: null,
    packages: packages,
  });

  return { ...run, registryPaths: registry.requests.map((request) => request.path) };
};
