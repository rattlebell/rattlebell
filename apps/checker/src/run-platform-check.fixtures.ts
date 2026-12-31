import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckResultDocument, PlatformCheckTask } from '@rattlebell/contract/checks';
import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { CheckerEnvironment } from './checker/environment.ts';
import type { CheckerLog, CheckerLogEvent, CheckerLogFacts } from './checker/log.ts';
import type { CheckerUser } from './checker/user.ts';
import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProverJob } from './prover-job.ts';
import type { PlatformCheckRunEnd } from './run-platform-check.ts';

import assert from 'node:assert/strict';
import { chown, mkdir, mkdtempDisposable, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import {
  buildPlatformCheckObjectKey,
  checkResultDocumentSchema,
  platformCheckCallerIdSchema,
  platformCheckResultFolderSchema,
} from '@rattlebell/contract/checks';
import { buildJsonAnswer, createFakeRegistry } from '@rattlebell/contract/client.fixtures';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

import { createCheckLog } from './check/command.ts';
import {
  acceptedAnswer,
  buildParserPackages,
  buildSpecPackageDocument,
  checkerEnvironmentVariables,
  checkIdentity,
  parserName,
  textName,
} from './checked-packages.fixtures.ts';
import { parseCheckerEnvironment } from './checker/environment.ts';
import { buildCheckerHomePaths, CHECKER_USER_NAME, endCheckerUserProcesses } from './checker/user.ts';
import { proverJobSchema } from './prover-job.ts';
import { runPlatformCheck } from './run-platform-check.ts';
import { listedToolchain, toolchainArchives } from './spec-toolchain.fixtures.ts';

export const STARTED_AT_MS = Date.UTC(2026, 11, 21, 9, 0);
export const compilerKey = formatCompilerKey(checkIdentity.compiler);

const specTask: PlatformCheckTask = {
  resultFolder: platformCheckResultFolderSchema.parse('runs/2026-12-21'),
  callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f1c2b7e'),
};

// Stands for this program under its command prove: it keeps its ids, its env, its stdin, and its arguments. What the
// spec left for it, it puts in its place: the line on stderr, the programs in the work folder, and the output. It exits
// with the code the spec left, or waits for its timeout where that is null.
const FAKE_PROGRAM_SCRIPT = `spec_folder="$1"
shift
id -u > "$spec_folder/uid"
id -g > "$spec_folder/gid"
env > "$spec_folder/env"
cat > "$spec_folder/stdin"
printf '%s\\n' "$@" > "$spec_folder/arguments"
cat "$spec_folder/stderr" >&2
cp -R "$spec_folder/programs" "$HOME/work/programs"
cat "$spec_folder/output"
exit_code="$(cat "$spec_folder/exit")"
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

type SpecProver = UserIds & {
  argumentsText: string;
  stdinText: string;
  // The file its arguments name, and what the schema read from it.
  jobText: string;
  job: ProverJob;
  // Its environment as env prints it, and the names of the variables in it.
  environmentText: string;
  variableNames: string[];
  // The file VERSION of the toolchain of the job.
  toolchainVersionText: string;
};

// The prover process runs as the user of the image, whose processes the run ends as a check does.
type SpecProcessesOfImage = {
  kind: 'of-the-image';
  user: CheckerUser;
};

// It runs as the own user, whose processes live on, and the run takes the end as that of their end.
type SpecProcessesOwn = {
  kind: 'own';
  end: ChildProcessOutcome;
};

type SpecProcesses = SpecProcessesOfImage | SpecProcessesOwn;

export type SpecCheckEnd = {
  end: PlatformCheckRunEnd;
  // Each object the storage took, in the order of the saves.
  savedObjects: SpecSavedObject[];
  // The result documents among them.
  savedDocuments: CheckResultDocument[];
  // null where the prover process was not started.
  prover: SpecProver | null;
  // What stood when the processes of the user were ended; null when they were not.
  atProcessesEnd: { hasProverRun: boolean; hasSavedObject: boolean; } | null;
  // What the home folder of the user held after the run, and each file below it.
  homeFileNames: string[];
  homeFiles: SpecHomeFile[];
  // The keys the check asked the bucket of the registry for.
  bucketKeys: string[];
  logEntries: SpecLogEntry[];
};

type SpecHomeFile = {
  path: string;
  bytes: Buffer;
};

type SpecSavedObject = {
  // Below the folder of the check.
  path: string;
  bytes: Buffer;
};

// What the fake prover process and the end of a check do, whatever registry the check reads.
export type SpecCheckParams = {
  // Left out, those of the own user with a clean end.
  processes?: SpecProcesses;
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
  timeoutSeconds?: number;
  // Stands before the bucket of the registry; null for an object the bucket answers.
  loadRegistryObject?: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad> | null;
  // Answers why the storage does not take the object of a path; null for one it takes.
  refuseSave?: (path: string) => string | null;
  // Runs at the moment the processes of the user end, with the folder the prover process left its programs in and what
  // takes a line the end writes to stderr.
  onProcessesEnd?: (programsFolderPath: string, onStderrLine: (line: string) => void) => Promise<void>;
};

export const buildReportedProgram = (name: string, text: string): { name: string; integrity: string; } =>
{
  return { name: name, integrity: computeIntegrity(Buffer.from(text)) };
};

const buildSpecEnvironment = (params: {
  registryUrl: string;
  readToken: string | null;
  timeoutSeconds: number;
}): CheckerEnvironment =>
{
  const environment = parseCheckerEnvironment({
    ...checkerEnvironmentVariables,
    PLATFORM_CHECK_REGISTRY_URL: params.registryUrl,
    PLATFORM_CHECK_TIMEOUT_SECONDS: String(params.timeoutSeconds),
    PLATFORM_CHECK_READ_TOKEN: params.readToken ?? undefined,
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

const hasProverRun = async (programFolderPath: string): Promise<boolean> =>
{
  return (await readdir(programFolderPath)).includes('arguments');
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

const loadProver = async (programFolderPath: string): Promise<SpecProver | null> =>
{
  if (!await hasProverRun(programFolderPath))
  {
    return null;
  }

  const argumentsText = await readFile(join(programFolderPath, 'arguments'), 'utf8');
  const [commandName, jobFilePath] = argumentsText.split('\n');

  assert.equal(commandName, 'prove');

  const jobText = await readFile(jobFilePath ?? '', 'utf8');
  const job = proverJobSchema.parse(JSON.parse(jobText));
  const environmentText = await readFile(join(programFolderPath, 'env'), 'utf8');

  return {
    uid: Number(await readFile(join(programFolderPath, 'uid'), 'utf8')),
    gid: Number(await readFile(join(programFolderPath, 'gid'), 'utf8')),
    argumentsText: argumentsText,
    stdinText: await readFile(join(programFolderPath, 'stdin'), 'utf8'),
    jobText: jobText,
    job: job,
    environmentText: environmentText,
    variableNames: listVariableNames(environmentText),
    toolchainVersionText: await readFile(join(job.toolchain.folderPath, 'VERSION'), 'utf8'),
  };
};

// Each object a run saved before its result document, with its text.
export const listSavedTexts = (run: SpecCheckEnd): { path: string; text: string; }[] =>
{
  const documentIndex = run.savedObjects.findIndex((object) => object.path === 'result.json');

  return run.savedObjects
    .slice(0, documentIndex === -1 ? undefined : documentIndex)
    .map((object) => ({ path: object.path, text: object.bytes.toString('utf8') }));
};

// Runs a check whose prover process is a script, against the registry the spec names. It loads without vitest, since the
// image runs it too, so its folders go with the run and not with a test.
export const runSpecCheckAgainst = async (
  params: SpecCheckParams & {
    registryUrl: string;
    fetch: typeof fetch;
    // null for a check of a public package.
    readToken: string | null;
    // Those whose tarballs the bucket of the registry holds.
    packages: CheckedPackage[];
  },
): Promise<SpecCheckEnd> =>
{
  const folderPathPrefix = join(tmpdir(), 'rattlebell-checker-spec-');
  await using programFolder = await mkdtempDisposable(folderPathPrefix);
  await using homeFolder = await mkdtempDisposable(folderPathPrefix);
  await using toolchainsFolder = await mkdtempDisposable(folderPathPrefix);
  const programPath = join(programFolder.path, 'program.sh');
  const processes: SpecProcesses = params.processes ?? { kind: 'own', end: { kind: 'exited', exitCode: 0 } };
  const checkerUser: CheckerUser = processes.kind === 'of-the-image'
    ? { ...processes.user, home: homeFolder.path }
    : buildOwnUser(homeFolder.path);

  for (const folder of [programFolder, homeFolder])
  {
    await chown(folder.path, checkerUser.uid, checkerUser.gid);
  }

  await writeFile(programPath, FAKE_PROGRAM_SCRIPT);
  const output = { answer: params.answer ?? acceptedAnswer, programs: [], takenCrates: [], ...params.outputFields };

  await writeFile(join(programFolder.path, 'output'), `${JSON.stringify(output)}\n`);
  await writeFile(join(programFolder.path, 'stderr'), `${params.stderrLine ?? 'a line of the tool'}\n`);
  await mkdir(join(programFolder.path, 'programs'));

  for (const [name, text] of Object.entries(params.programTexts ?? {}))
  {
    await writeFile(join(programFolder.path, 'programs', name), text);
  }

  await writeFile(join(programFolder.path, 'exit'), String(params.exitCode === undefined ? 0 : params.exitCode));

  const savedObjects: SpecSavedObject[] = [];
  let atProcessesEnd: SpecCheckEnd['atProcessesEnd'] = null;
  const registryObjects = buildRegistryObjects(params.packages);
  const bucketKeys: string[] = [];
  const logEntries: SpecLogEntry[] = [];
  const recordLogEntry: CheckerLog = (event, facts) =>
  {
    logEntries.push({ event: event, facts: facts });
  };

  const environment = buildSpecEnvironment({
    registryUrl: params.registryUrl,
    readToken: params.readToken,
    timeoutSeconds: params.timeoutSeconds ?? 3600,
  });

  const end = await runPlatformCheck({
    environment: environment,
    startedAtMs: STARTED_AT_MS,
    storage: {
      loadRegistryObject: (key, signal) =>
      {
        bucketKeys.push(key);

        return params.loadRegistryObject?.(key, signal) ?? Promise.resolve(buildBucketObjectLoad(registryObjects, key));
      },
      saveObject: async ({ buildKey, body }) =>
      {
        const path = buildKey(specTask).slice(buildPlatformCheckObjectKey(specTask, '').length);
        const refusal = params.refuseSave?.(path) ?? null;

        if (refusal !== null)
        {
          return { success: false, error: refusal };
        }

        savedObjects.push({
          path: path,
          bytes: body.kind === 'file' ? await readFile(body.filePath) : Buffer.from(body.bytes),
        });

        return { success: true, value: null };
      },
    },
    fetch: params.fetch,
    checkerUser: checkerUser,
    pathVariable: process.env['PATH'] ?? '/usr/bin:/bin',
    programCommand: ['/bin/sh', programPath, programFolder.path],
    toolchainsFolderPath: toolchainsFolder.path,
    bellVersion: versionSchema.parse('0.9.0'),
    endCheckerProcesses: async (onStderrLine) =>
    {
      atProcessesEnd = {
        hasProverRun: await hasProverRun(programFolder.path),
        hasSavedObject: savedObjects.length > 0,
      };
      await params.onProcessesEnd?.(
        join(buildCheckerHomePaths(homeFolder.path).workFolderPath, 'programs'),
        onStderrLine,
      );

      return processes.kind === 'of-the-image'
        ? endCheckerUserProcesses(checkerUser, onStderrLine)
        : processes.end;
    },
    now: () => STARTED_AT_MS,
    log: createCheckLog(environment.memberAccess, recordLogEntry),
  });

  return {
    end: end,
    savedObjects: savedObjects,
    savedDocuments: savedObjects
      .filter((object) => object.path === 'result.json')
      .map((object) => checkResultDocumentSchema.parse(JSON.parse(object.bytes.toString('utf8')))),
    prover: await loadProver(programFolder.path),
    atProcessesEnd: atProcessesEnd,
    homeFileNames: await readdir(homeFolder.path),
    homeFiles: await loadFilesBelow(homeFolder.path),
    bucketKeys: bucketKeys,
    logEntries: logEntries,
  };
};

// Runs the check of a public package against a registry that stands in this process.
export const runSpecCheck = async (
  params: SpecCheckParams & {
    parserTarball?: Buffer;
    toolchainAnswer?: FakeRegistryAnswer;
    checkAnswer?: FakeRegistryAnswer;
    documentAnswer?: FakeRegistryAnswer;
  },
): Promise<SpecCheckEnd> =>
{
  const packages = buildParserPackages();
  const parserTarball = params.parserTarball ?? packages.parser.tarball;
  const parser = { ...packages.parser, tarball: parserTarball, integrity: computeIntegrity(parserTarball) };
  const text = packages.text;
  const registry = createFakeRegistry();

  registry.answerRoute('GET /api/v1/toolchain-list', [
    params.toolchainAnswer ?? buildJsonAnswer(200, { toolchains: [listedToolchain] }),
  ]);
  registry.answerRoute(
    `GET /api/v1/packages/acme__parser/versions/1.4.0/checks/${encodeURIComponent(compilerKey)}`,
    [params.checkAnswer ?? buildJsonAnswer(200, runningCheck)],
  );
  registry.answerRoute(`GET /api/v1/packages/${parserName}/document`, [
    buildJsonAnswer(200, buildSpecPackageDocument({ ...parser, sizeBytes: parser.tarball.length })),
  ]);
  registry.answerRoute(`GET /api/v1/packages/${textName}/document`, [
    params.documentAnswer
      ?? buildJsonAnswer(200, buildSpecPackageDocument({ ...text, sizeBytes: text.tarball.length })),
  ]);

  return runSpecCheckAgainst({
    ...params,
    registryUrl: 'https://registry.example.com',
    fetch: registry.fetch,
    readToken: null,
    packages: [parser, text],
  });
};
