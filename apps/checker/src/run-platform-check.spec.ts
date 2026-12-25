import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { PlatformCheckResultDocument } from '@rattlebell/contract/platform-checks';

import type { CheckerEnvironment } from './checker-environment.ts';
import type { CheckerLogEvent, CheckerLogFacts } from './checker-log.ts';
import type { PlatformCheckResultSave } from './platform-check-storage.ts';
import type { PlatformCheckRunEnd } from './run-platform-check.ts';

import { chmod, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildJsonAnswer, createFakeRegistry } from '@rattlebell/contract/client.fixtures';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { describe, expect, it } from 'vitest';

import {
  acceptedVersionEntry,
  buildCheckOutput,
  CHECK_RATTLE,
  checkProvenance,
  dependencyEntry,
  goalFailedRefusal,
  goalFailedVersionEntry,
  pendingCheck,
  resultIdentity,
  undecidedDocument,
} from './check-answer.fixtures.ts';
import { parseCheckerEnvironment } from './checker-environment.ts';
import { runPlatformCheck } from './run-platform-check.ts';

const REGISTRY_URL = 'https://registry.example.com';
const STARTED_AT_MS = Date.UTC(2026, 11, 21, 9, 0);
const CHECK_ROUTE = `GET /api/v1/packages/acme__parser/versions/1.4.0/platform-checks/${CHECK_RATTLE}`;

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

const rootEntry = { name: 'platform_check_root', version: '0.0.0', state: 'accepted' };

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
  return JSON.stringify(buildCheckOutput(packages));
};

const buildSpecEnvironment = (timeoutSeconds: number): CheckerEnvironment =>
{
  const environment = parseCheckerEnvironment({
    PLATFORM_CHECK_RUN_ID: 'run-spec',
    PLATFORM_CHECK_NAME: 'acme__parser',
    PLATFORM_CHECK_VERSION: '1.4.0',
    PLATFORM_CHECK_RATTLE: CHECK_RATTLE,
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
  now?: () => number;
}): Promise<SpecRun> =>
{
  if (process.getuid === undefined || process.getgid === undefined)
  {
    throw new Error('The spec runs on a POSIX system, which has user ids.');
  }

  const binFolderPath = await createTemporaryFolder();
  // bell prints its folder through pwd, which names the real path.
  const homeFolderPath = await realpath(await createTemporaryFolder());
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
    fetch: registry.fetch,
    checkerUser: checkerUser,
    pathVariable: `${binFolderPath}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
    endCheckerProcesses: async () =>
    {
      callsAtProcessesEnd = await loadCalls(binFolderPath);

      return params.processesEnd ?? { kind: 'exited', exitCode: 0 };
    },
    now: params.now ?? (() => STARTED_AT_MS),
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
    expect(run.savedDocuments).toEqual([{ ...resultIdentity, provenance: checkProvenance, state: 'accepted' }]);
    const projectFolderPath = join(run.homeFolderPath, 'project');

    expect(formatCallsWithOrigin(run.calls)).toEqual([
      `toolchain install ${CHECK_RATTLE} --proof-kit --json | cwd=${projectFolderPath} | registry=origin`,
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

  it('logs how long each command of bell took', async () =>
  {
    let nowMs = STARTED_AT_MS;

    const run = await runSpecCheck({
      bellAnswers: {
        check: { stdout: buildCheckOutputLine([dependencyEntry, acceptedVersionEntry]), exitCode: 0 },
      },
      // Each read of the clock finds it two seconds later than the read before.
      now: () =>
      {
        nowMs += 2000;

        return nowMs;
      },
    });

    const endedCommands = run.logEntries.filter((entry) => entry.event === 'command-ended').map((entry) =>
    {
      return entry.facts;
    });

    expect(endedCommands).toEqual([
      {
        command: `bell toolchain install ${CHECK_RATTLE} --proof-kit --json`,
        outcome: 'exited with the code 0',
        durationMs: 2000,
      },
      { command: 'bell install --json', outcome: 'exited with the code 0', durationMs: 2000 },
      { command: 'bell check --json --timeout 3540', outcome: 'exited with the code 0', durationMs: 2000 },
    ]);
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

    expect(manifest.failedProofDependencies).toEqual({ acme__parser: '1.4.0', core_text: '2.0.1' });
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

  it('saves refused for a check that exits 2 with a refusal', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        check: { stdout: buildCheckOutputLine([dependencyEntry, goalFailedVersionEntry]), exitCode: 2 },
      },
    });

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([
      { ...resultIdentity, provenance: checkProvenance, state: 'refused', refusal: goalFailedRefusal },
    ]);
    expect(findUndecidedReason(run)).toBeNull();
  });

  it('saves undecided with the reason the output of bell check gives, once the processes ended', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        check: {
          stdout: buildCheckOutputLine([
            dependencyEntry,
            { name: 'acme__parser', version: '1.4.0', state: 'undecided', cause: { kind: 'timed-out' } },
          ]),
          exitCode: 3,
        },
      },
    });

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([{ ...undecidedDocument, provenance: checkProvenance }]);
    expect(findUndecidedReason(run)).toBe('bell check answered undecided for the version under check');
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

  it('names the error code the --json output of a failed install gives in the undecided reason', async () =>
  {
    const run = await runSpecCheck({
      bellAnswers: {
        install: {
          stdout: JSON.stringify({
            ok: false,
            error: { code: 'registry-unreachable', message: 'the registry did not answer', fix: 'try again' },
          }),
          exitCode: 1,
        },
      },
    });

    expect(run.savedDocuments).toEqual([undecidedDocument]);
    expect(findUndecidedReason(run)).toBe(
      'bell install --json exited with the code 1 with the error registry-unreachable',
    );
    expect(run.calls).toHaveLength(2);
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
      processesEnd: { kind: 'timed-out', exitCode: null },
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
