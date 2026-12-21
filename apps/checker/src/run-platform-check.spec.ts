import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { PlatformCheckResultDocument } from '@rattlebell/contract/platform-checks';

import type { CheckerEnvironment } from './checker-environment.ts';
import type { CheckerLogEvent, CheckerLogFacts } from './checker-log.ts';
import type { PlatformCheckResultSave } from './platform-check-storage.ts';
import type { PlatformCheckRunEnd } from './run-platform-check.ts';

import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRegistryClient } from '@rattlebell/contract/client';
import { buildJsonAnswer, createFakeRegistry } from '@rattlebell/contract/client.fixtures';
import { checkCommandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { describe, expect, it, onTestFinished } from 'vitest';

import { parseCheckerEnvironment } from './checker-environment.ts';
import { runAsCheckerUser } from './checker-user.ts';
import { runPlatformCheck } from './run-platform-check.ts';

const REGISTRY_URL = 'https://registry.example.com';
const RATTLE = 'd'.repeat(40);
const STARTED_AT_MS = Date.UTC(2026, 11, 21, 9, 0);
const CHECK_ROUTE = `GET /api/v1/packages/acme__parser/versions/1.4.0/platform-checks/${RATTLE}`;

// The fake bell records each call with its folder and its registry, keeps the env of each subcommand, writes the
// answer the spec left for the subcommand to stdout, and exits with the code the spec left.
const FAKE_BELL_SCRIPT = `#!/bin/sh
spec_folder="$(dirname "$0")"
subcommand="$1"
printf '%s | cwd=%s | registry=%s\\n' "$*" "$(pwd)" "\${RATTLEBELL_REGISTRY:-none}" >> "$spec_folder/calls.log"
env > "$spec_folder/$subcommand.env"
echo "stderr of $subcommand" >&2
if [ -f "$spec_folder/$subcommand.out" ]; then cat "$spec_folder/$subcommand.out"; fi
if [ -f "$spec_folder/$subcommand.exit" ]; then exit "$(cat "$spec_folder/$subcommand.exit")"; fi
exit 0
`;

const pendingCheck = {
  name: 'acme__parser',
  version: '1.4.0',
  rattle: RATTLE,
  dependencies: { core_text: '2.0.1' },
  queuedAt: '2026-12-20T10:00:00.000Z',
  state: 'pending',
};

const goalFailedRefusal = {
  kind: 'goal-failed',
  step: 'contracts',
  goal: 'parse_total',
  place: { path: 'src/lib.rt', line: 4, column: 1 },
};

const dependencyEntry = { name: 'core_text', version: '2.0.1', state: 'accepted' };
const acceptedVersionEntry = { name: 'acme__parser', version: '1.4.0', state: 'accepted' };
const goalFailedVersionEntry = { name: 'acme__parser', version: '1.4.0', state: 'refused', refusal: goalFailedRefusal };
const rootEntry = { name: 'platform_check_root', version: '0.0.0', state: 'accepted' };

const identity = { formatVersion: 1, name: 'acme__parser', version: '1.4.0', rattle: RATTLE };
const undecidedDocument = { ...identity, state: 'undecided' };

type BellSubcommand = 'toolchain' | 'install' | 'check';

type BellAnswer = {
  stdout: string;
  exitCode: number;
};

type SpecLogEntry = {
  event: CheckerLogEvent;
  facts: CheckerLogFacts;
};

type SpecRun = {
  end: PlatformCheckRunEnd;
  savedDocuments: PlatformCheckResultDocument[];
  calls: string[];
  // The calls of bell the process ender found when it was called, null when it was not called.
  callsAtProcessesEnd: string[] | null;
  logEntries: SpecLogEntry[];
  binFolderPath: string;
  homeFolderPath: string;
};

const buildCheckOutputLine = (packages: unknown[]): string =>
{
  return JSON.stringify(checkCommandJsonDocumentSchema.parse({ ok: true, result: { packages: packages } }));
};

const createTemporaryFolder = async (): Promise<string> =>
{
  const folderPath = await realpath(await mkdtemp(join(tmpdir(), 'rattlebell-checker-spec-')));

  onTestFinished(async () =>
  {
    await rm(folderPath, { recursive: true, force: true });
  });

  return folderPath;
};

const buildSpecEnvironment = (timeoutSeconds: number): CheckerEnvironment =>
{
  const environment = parseCheckerEnvironment({
    PLATFORM_CHECK_RUN_ID: 'run-spec',
    PLATFORM_CHECK_NAME: 'acme__parser',
    PLATFORM_CHECK_VERSION: '1.4.0',
    PLATFORM_CHECK_RATTLE: RATTLE,
    PLATFORM_CHECK_TIMEOUT_SECONDS: String(timeoutSeconds),
    PLATFORM_CHECK_REGISTRY_URL: REGISTRY_URL,
    PLATFORM_CHECK_REGISTRY_BUCKET_NAME: 'registry-objects',
    PLATFORM_CHECK_RESULTS_BUCKET_NAME: 'platform-check-results',
    PLATFORM_CHECK_RESULT_FOLDER: 'runs',
    AWS_REGION: 'eu-central-1',
  });

  if (!environment.success)
  {
    throw new Error(`The spec environment is invalid: ${environment.variableNames.join(', ')}.`);
  }

  return environment.value;
};

const loadCalls = async (binFolderPath: string): Promise<string[]> =>
{
  const text = await readFile(join(binFolderPath, 'calls.log'), 'utf8').catch(() => '');

  return text.split('\n').filter((line) => line !== '');
};

const loadEnvNames = async (binFolderPath: string, subcommand: BellSubcommand): Promise<string[]> =>
{
  const text = await readFile(join(binFolderPath, `${subcommand}.env`), 'utf8');
  // The shell sets these itself.
  const shellNames = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

  return text.split('\n')
    .map((line) => line.split('=')[0] ?? '')
    .filter((name) => name !== '' && !shellNames.has(name))
    .toSorted();
};

const runSpecCheck = async (params: {
  checkAnswers?: FakeRegistryAnswer[];
  bellAnswers?: Partial<Record<BellSubcommand, BellAnswer>>;
  timeoutSeconds?: number;
  save?: PlatformCheckResultSave;
  processesEnd?: ChildProcessOutcome;
}): Promise<SpecRun> =>
{
  if (process.getuid === undefined || process.getgid === undefined)
  {
    throw new Error('The spec runs on a POSIX system, which has user ids.');
  }

  const binFolderPath = await createTemporaryFolder();
  const homeFolderPath = await createTemporaryFolder();
  const bellPath = join(binFolderPath, 'bell');

  await writeFile(bellPath, FAKE_BELL_SCRIPT);
  await chmod(bellPath, 0o755);

  for (const [subcommand, answer] of Object.entries(params.bellAnswers ?? {}))
  {
    await writeFile(join(binFolderPath, `${subcommand}.out`), `${answer.stdout}\n`);
    await writeFile(join(binFolderPath, `${subcommand}.exit`), String(answer.exitCode));
  }

  const registry = createFakeRegistry();

  registry.answerRoute(CHECK_ROUTE, params.checkAnswers ?? [buildJsonAnswer(200, pendingCheck)]);

  const savedDocuments: PlatformCheckResultDocument[] = [];
  const logEntries: SpecLogEntry[] = [];
  let callsAtProcessesEnd: string[] | null = null;
  // Setting the ids of the own user needs no root, so the spec runs bell as the user that runs the spec.
  const checkerUser = { name: 'checker', uid: process.getuid(), gid: process.getgid(), home: homeFolderPath };

  const end = await runPlatformCheck({
    environment: buildSpecEnvironment(params.timeoutSeconds ?? 3600),
    startedAtMs: STARTED_AT_MS,
    storage: {
      loadRegistryObject: () =>
      {
        return Promise.resolve({ kind: 'not-found' });
      },
      saveResultDocument: (document) =>
      {
        savedDocuments.push(document);

        return Promise.resolve(params.save ?? { kind: 'saved' });
      },
    },
    registryClient: createRegistryClient({ baseUrl: REGISTRY_URL, fetch: registry.fetch, token: null }),
    fetch: registry.fetch,
    checkerUser: checkerUser,
    runCheckerCommand: (commandParams) =>
    {
      return runAsCheckerUser({
        ...commandParams,
        user: checkerUser,
        pathVariable: `${binFolderPath}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      });
    },
    endCheckerProcesses: async () =>
    {
      callsAtProcessesEnd = await loadCalls(binFolderPath);

      return params.processesEnd ?? { kind: 'exited', exitCode: 0 };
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
    calls: await loadCalls(binFolderPath),
    callsAtProcessesEnd: callsAtProcessesEnd,
    logEntries: logEntries,
    binFolderPath: binFolderPath,
    homeFolderPath: homeFolderPath,
  };
};

const findUndecidedReason = (run: SpecRun): CheckerLogFacts[string] | null =>
{
  return run.logEntries.find((entry) => entry.event === 'check-undecided')?.facts['reason'] ?? null;
};

// The port of the registry origin differs per run, so the call names it as origin.
const formatCallsWithOrigin = (calls: string[]): string[] =>
{
  return calls.map((call) => call.replace(/registry=http:\/\/127\.0\.0\.1:\d+$/u, 'registry=origin'));
};

describe('runPlatformCheck', () =>
{
  it('installs against the registry origin, checks without it, ends the processes, and saves accepted', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        check: {
          stdout: buildCheckOutputLine([
            dependencyEntry,
            acceptedVersionEntry,
            rootEntry,
          ]),
          exitCode: 0,
        },
      },
    });

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([{ ...identity, state: 'accepted' }]);
    const projectFolderPath = join(run.homeFolderPath, 'project');

    expect(formatCallsWithOrigin(run.calls)).toEqual([
      `toolchain install ${RATTLE} --json | cwd=${projectFolderPath} | registry=origin`,
      `install --json | cwd=${projectFolderPath} | registry=origin`,
      `check --json --timeout 3550 | cwd=${projectFolderPath} | registry=none`,
    ]);
    expect(run.callsAtProcessesEnd).toEqual(run.calls);
    expect(run.logEntries).toContainEqual({
      event: 'command-stderr',
      facts: { command: 'bell check --json --timeout 3550', line: 'stderr of check' },
    });
    expect(run.logEntries.at(-1)).toEqual({ event: 'result-saved', facts: { state: 'accepted' } });
  });

  it('writes the project of the check and runs bell with the allowlisted env alone', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        check: {
          stdout: buildCheckOutputLine([dependencyEntry, acceptedVersionEntry]),
          exitCode: 0,
        },
      },
    });

    const manifest = manifestSchema.parse(
      JSON.parse(await readFile(join(run.homeFolderPath, 'project', 'rattlebell.json'), 'utf8')),
    );

    expect(manifest.unsafeDependencies).toEqual({ acme__parser: '1.4.0', core_text: '2.0.1' });
    expect(await readFile(join(run.homeFolderPath, 'project', 'src', 'lib.rt'), 'utf8')).toBe('');
    expect(await loadEnvNames(run.binFolderPath, 'install')).toEqual([
      'HOME',
      'LANG',
      'PATH',
      'RATTLEBELL_HOME',
      'RATTLEBELL_REGISTRY',
      'TMPDIR',
      'USER',
    ]);
    expect(await loadEnvNames(run.binFolderPath, 'check')).toEqual([
      'HOME',
      'LANG',
      'PATH',
      'RATTLEBELL_HOME',
      'TMPDIR',
      'USER',
    ]);
  });

  it.each<{ title: string; packages: unknown[]; exitCode: number; document: unknown; }>([
    {
      title: 'refused with the failed goal',
      packages: [dependencyEntry, goalFailedVersionEntry],
      exitCode: 1,
      document: { ...identity, state: 'refused', refusal: goalFailedRefusal },
    },
    {
      title: 'refused for a refused dependency version of the check',
      packages: [
        { name: 'core_text', version: '2.0.1', state: 'refused', refusal: goalFailedRefusal },
        {
          name: 'acme__parser',
          version: '1.4.0',
          state: 'refused',
          refusal: { kind: 'dependency-refused', name: 'core_text', version: '2.0.1' },
        },
      ],
      exitCode: 1,
      document: {
        ...identity,
        state: 'refused',
        refusal: { kind: 'dependency-refused', name: 'core_text', version: '2.0.1' },
      },
    },
  ])('saves $title', async (testCase) =>
  {
    const run = await runSpecCheck({
      bellAnswers: { check: { stdout: buildCheckOutputLine(testCase.packages), exitCode: testCase.exitCode } },
    });

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([testCase.document]);
    expect(findUndecidedReason(run)).toBeNull();
  });

  it.each<{ title: string; stdout: string; reason: string; }>([
    {
      title: 'an undecided version',
      stdout: buildCheckOutputLine([
        dependencyEntry,
        { name: 'acme__parser', version: '1.4.0', state: 'undecided', cause: { kind: 'timed-out' } },
      ]),
      reason: 'bell check answered undecided for the version under check',
    },
    {
      title: 'a refusal for a dependency outside the check',
      stdout: buildCheckOutputLine([
        dependencyEntry,
        {
          name: 'acme__parser',
          version: '1.4.0',
          state: 'refused',
          refusal: { kind: 'dependency-refused', name: 'core_lexer', version: '1.0.0' },
        },
      ]),
      reason:
        'bell check refused the version under check for the dependency core_lexer 1.0.0, which is not a dependency version of the check',
    },
    {
      title: 'a package set that differs from the check',
      stdout: buildCheckOutputLine([
        dependencyEntry,
        { name: 'core_lexer', version: '1.0.0', state: 'accepted' },
        acceptedVersionEntry,
      ]),
      reason:
        'the packages of the output of bell check differ from the version under check and the dependency versions of the check',
    },
    {
      title: 'an output that ended with an error',
      stdout: JSON.stringify(
        checkCommandJsonDocumentSchema.parse({
          ok: false,
          error: { code: 'proof-kit-not-installed', message: 'No proof kit.', fix: 'Install it.' },
        }),
      ),
      reason: 'bell check ended with the error proof-kit-not-installed',
    },
    {
      title: 'an unparsable line',
      stdout: 'Checking 2 crates',
      reason: 'the stdout line of bell check is not JSON',
    },
  ])('saves undecided for $title', async (testCase) =>
  {
    const run = await runSpecCheck({ bellAnswers: { check: { stdout: testCase.stdout, exitCode: 1 } } });

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe(testCase.reason);
    expect(run.callsAtProcessesEnd).toHaveLength(3);
  });

  it('saves undecided for a failed install, runs no build, and still ends the processes', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: { install: { stdout: '{"ok":false}', exitCode: 1 } },
    });

    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe('bell install --json exited with the code 1');
    expect(run.calls).toHaveLength(2);
    expect(run.callsAtProcessesEnd).toEqual(run.calls);
  });

  it('saves undecided for a check that is not pending, and runs no command', async () =>
  {
    const run = await runSpecCheck({
      checkAnswers: [
        buildJsonAnswer(200, { ...pendingCheck, state: 'accepted', finishedAt: '2026-12-20T11:00:00.000Z' }),
      ],
    });

    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe('the check is accepted, not pending');
    expect(run.calls).toEqual([]);
    expect(run.callsAtProcessesEnd).toBeNull();
  });

  it('saves undecided for a check the registry does not answer', async () =>
  {
    const run = await runSpecCheck({
      checkAnswers: [
        buildJsonAnswer(404, { code: 'not-found', message: 'No such check.', fix: 'Queue the check.' }),
      ],
    });

    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe('the registry answered the check with the error not-found');
    expect(run.calls).toEqual([]);
  });

  it('saves undecided once the deadline leaves bell check no budget, and runs no build', async () =>
  {
    const run = await runSpecCheck({ timeoutSeconds: 50 });

    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe('the deadline leaves bell check less than one second');
    expect(run.calls.map((call) => call.split(' ')[0])).toEqual(['toolchain', 'install']);
  });

  it('saves undecided when the processes of the checker user did not end', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        check: {
          stdout: buildCheckOutputLine([dependencyEntry, acceptedVersionEntry]),
          exitCode: 0,
        },
      },
      processesEnd: { kind: 'timed-out' },
    });

    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe(
      'the end of the processes of the checker user was stopped by its timeout',
    );
  });

  it('ends with result-not-saved for a failed save, and logs it', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        check: {
          stdout: buildCheckOutputLine([dependencyEntry, acceptedVersionEntry]),
          exitCode: 0,
        },
      },
      save: { kind: 'failed', reason: 'AccessDenied' },
    });

    expect(run.end).toBe('result-not-saved');
    expect(run.logEntries.at(-1)).toEqual({ event: 'result-not-saved', facts: { reason: 'AccessDenied' } });
  });
});
