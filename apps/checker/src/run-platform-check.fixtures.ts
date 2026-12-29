import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckResultDocument } from '@rattlebell/contract/checks';
import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { CheckerEnvironment } from './checker/environment.ts';
import type { CheckerLogEvent, CheckerLogFacts } from './checker/log.ts';
import type { CheckerUser } from './checker/user.ts';
import type { CheckObjectSave, ProgramFile, RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProverJob } from './prover-job.ts';
import type { PlatformCheckRunEnd } from './run-platform-check.ts';

import assert from 'node:assert/strict';
import { chown, mkdir, mkdtempDisposable, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildJsonAnswer, createFakeRegistry } from '@rattlebell/contract/client.fixtures';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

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

// Stands for this program under its command prove: it keeps its ids, its env, its stdin, and its arguments, writes a
// line to stderr, leaves the programs the spec left for it in the work folder, prints the output the spec left for it,
// and exits with the code the spec left, or waits for its timeout where that is null.
const FAKE_PROGRAM_SCRIPT = `spec_folder="$1"
shift
id -u > "$spec_folder/uid"
id -g > "$spec_folder/gid"
env > "$spec_folder/env"
cat > "$spec_folder/stdin"
printf '%s\\n' "$@" > "$spec_folder/arguments"
echo 'a line of the tool' >&2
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
  // The names of the variables of its environment.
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

type SpecRun = {
  end: PlatformCheckRunEnd;
  savedDocuments: CheckResultDocument[];
  // Each saved program with whether the document stood already.
  savedPrograms: { name: string; text: string; isAfterDocument: boolean; }[];
  logEntries: SpecLogEntry[];
  // null where the prover process was not started.
  prover: SpecProver | null;
  // What stood when the processes of the user were ended; null when they were not.
  atProcessesEnd: { hasProverRun: boolean; hasSavedDocument: boolean; } | null;
  // What the home folder of the user held after the run.
  homeFileNames: string[];
};

export const buildReportedProgram = (name: string, text: string): { name: string; integrity: string; } =>
{
  return { name: name, integrity: computeIntegrity(Buffer.from(text)) };
};

const buildSpecEnvironment = (timeoutSeconds: number): CheckerEnvironment =>
{
  const environment = parseCheckerEnvironment({
    ...checkerEnvironmentVariables,
    PLATFORM_CHECK_TIMEOUT_SECONDS: String(timeoutSeconds),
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

const loadVariableNames = async (programFolderPath: string): Promise<string[]> =>
{
  const text = await readFile(join(programFolderPath, 'env'), 'utf8');
  // The shell sets these itself.
  const shellNames = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

  return text.split('\n')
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

  return {
    uid: Number(await readFile(join(programFolderPath, 'uid'), 'utf8')),
    gid: Number(await readFile(join(programFolderPath, 'gid'), 'utf8')),
    argumentsText: argumentsText,
    stdinText: await readFile(join(programFolderPath, 'stdin'), 'utf8'),
    jobText: jobText,
    job: job,
    variableNames: await loadVariableNames(programFolderPath),
    toolchainVersionText: await readFile(join(job.toolchain.folderPath, 'VERSION'), 'utf8'),
  };
};

// Runs a check whose prover process is a script. It loads without vitest, since the image runs it too, so its folders
// go with the run and not with a test.
export const runSpecCheck = async (params: {
  // Left out, those of the own user with a clean end.
  processes?: SpecProcesses;
  // The answer the prover process prints.
  answer?: unknown;
  // What it prints beside its answer.
  outputFields?: Record<string, unknown>;
  // The programs it leaves in the work folder, each text by its name.
  programTexts?: Record<string, string>;
  // null for a prover process that runs until its timeout.
  exitCode?: number | null;
  parserTarball?: Buffer;
  toolchainAnswer?: FakeRegistryAnswer;
  checkAnswer?: FakeRegistryAnswer;
  documentAnswer?: FakeRegistryAnswer;
  // Stands before the bucket of the registry.
  loadRegistryObject?: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad> | null;
  timeoutSeconds?: number;
  save?: CheckObjectSave;
  // null for a program that is saved.
  saveProgram?: (program: ProgramFile, signal: AbortSignal) => CheckObjectSave | null;
  // Runs at the moment the processes of the user end, with the folder the prover process left its programs in and what
  // takes a line the end writes to stderr.
  onProcessesEnd?: (programsFolderPath: string, onStderrLine: (line: string) => void) => Promise<void>;
}): Promise<SpecRun> =>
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
  const output = { answer: params.answer ?? acceptedAnswer, programs: [], ...params.outputFields };

  await writeFile(join(programFolder.path, 'output'), `${JSON.stringify(output)}\n`);
  await mkdir(join(programFolder.path, 'programs'));

  for (const [name, text] of Object.entries(params.programTexts ?? {}))
  {
    await writeFile(join(programFolder.path, 'programs', name), text);
  }

  await writeFile(join(programFolder.path, 'exit'), String(params.exitCode === undefined ? 0 : params.exitCode));

  const packages = buildParserPackages();
  const parserTarball = params.parserTarball ?? packages.parser.tarball;
  const parser = { ...packages.parser, tarball: parserTarball, integrity: computeIntegrity(parserTarball) };
  const text = packages.text;
  const registryObjects = buildRegistryObjects([parser, text]);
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

  const savedDocuments: CheckResultDocument[] = [];
  const savedPrograms: SpecRun['savedPrograms'] = [];
  const logEntries: SpecLogEntry[] = [];
  let atProcessesEnd: SpecRun['atProcessesEnd'] = null;

  const end = await runPlatformCheck({
    environment: buildSpecEnvironment(params.timeoutSeconds ?? 3600),
    startedAtMs: STARTED_AT_MS,
    storage: {
      loadRegistryObject: (key, signal) =>
      {
        const bytes = registryObjects.get(key);
        const load: RegistryObjectLoad = bytes === undefined
          ? { success: false, error: 'NoSuchKey' }
          : { success: true, value: Readable.from([bytes]) };

        return params.loadRegistryObject?.(key, signal) ?? Promise.resolve(load);
      },
      saveProgram: (program, signal) =>
      {
        const refusal = params.saveProgram?.(program, signal) ?? null;

        if (refusal !== null)
        {
          return Promise.resolve(refusal);
        }

        savedPrograms.push({
          name: program.name,
          text: program.bytes.toString('utf8'),
          isAfterDocument: savedDocuments.length > 0,
        });

        return Promise.resolve({ success: true, value: null });
      },
      saveResultDocument: (document) =>
      {
        savedDocuments.push(document);

        return Promise.resolve(params.save ?? { success: true, value: null });
      },
    },
    fetch: registry.fetch,
    checkerUser: checkerUser,
    pathVariable: process.env['PATH'] ?? '/usr/bin:/bin',
    programCommand: ['/bin/sh', programPath, programFolder.path],
    toolchainsFolderPath: toolchainsFolder.path,
    bellVersion: versionSchema.parse('0.9.0'),
    endCheckerProcesses: async (onStderrLine) =>
    {
      atProcessesEnd = {
        hasProverRun: await hasProverRun(programFolder.path),
        hasSavedDocument: savedDocuments.length > 0,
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
    log: (event, facts) =>
    {
      logEntries.push({ event: event, facts: facts });
    },
  });

  return {
    end: end,
    savedDocuments: savedDocuments,
    savedPrograms: savedPrograms,
    logEntries: logEntries,
    prover: await loadProver(programFolder.path),
    atProcessesEnd: atProcessesEnd,
    homeFileNames: await readdir(homeFolder.path),
  };
};
