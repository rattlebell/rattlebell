import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer, CheckResultDocument } from '@rattlebell/contract/checks';
import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { CheckerEnvironment } from './checker-environment.ts';
import type { CheckerLogEvent, CheckerLogFacts } from './checker-log.ts';
import type { CheckResultSave, RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProverJob } from './prover-job.ts';
import type { PlatformCheckRunEnd } from './run-platform-check.ts';

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildJsonAnswer, createFakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { getCompilerArchives, getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import { buildCompilerArchiveKey, buildTarballKey } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildParserPackages,
  buildSpecPackageDocument,
  checkIdentity,
  parserName,
  textName,
} from './checked-packages.fixtures.ts';
import { parseCheckerEnvironment } from './checker-environment.ts';
import { proverJobSchema } from './prover-job.ts';
import { runPlatformCheck } from './run-platform-check.ts';
import { listedToolchain, toolchainArchives } from './spec-toolchain.fixtures.ts';

const STARTED_AT_MS = Date.UTC(2026, 11, 21, 9, 0);
const COMPILER_KEY = formatCompilerKey(checkIdentity.compiler);

// Stands for this program under its command prove: it keeps its arguments, its env, and its stdin, writes a line to
// stderr, and prints the output the spec left for it.
const FAKE_PROGRAM_SCRIPT = `spec_folder="$1"
shift
printf '%s\\n' "$@" > "$spec_folder/arguments"
env > "$spec_folder/env"
cat > "$spec_folder/stdin"
echo 'a line of the tool' >&2
cat "$spec_folder/output"
exit "$(cat "$spec_folder/exit")"
`;

const acceptedAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

const runningCheck = {
  ...checkIdentity,
  progress: 'running',
  queuedAt: '2026-12-20T10:00:00.000Z',
  startedAt: '2026-12-21T09:00:00.000Z',
  dependencies: { [textName]: '2.0.1' },
};

const integrities = getToolchainIntegrities(listedToolchain);

const provenance = {
  ...integrities,
  proofSystem: { name: 'cargo-rattle', methodVersion: 1 },
  bellVersion: '0.9.0',
};

type SpecLogEntry = {
  event: CheckerLogEvent;
  facts: CheckerLogFacts;
};

type SpecRun = {
  end: PlatformCheckRunEnd;
  savedDocuments: CheckResultDocument[];
  logEntries: SpecLogEntry[];
  // null where the prover process was not started.
  job: ProverJob | null;
  // Whether the prover process had run when the processes of the user were ended; null when they were not.
  wasProverRunAtProcessesEnd: boolean | null;
  // Holds what the prover process was given.
  programFolderPath: string;
  homeFolderPath: string;
};

const buildSpecEnvironment = (timeoutSeconds: number): CheckerEnvironment =>
{
  const environment = parseCheckerEnvironment({
    PLATFORM_CHECK_RUN_ID: 'run-spec',
    PLATFORM_CHECK_NAME: checkIdentity.name,
    PLATFORM_CHECK_VERSION: checkIdentity.version,
    PLATFORM_CHECK_COMPILER: COMPILER_KEY,
    PLATFORM_CHECK_TIMEOUT_SECONDS: String(timeoutSeconds),
    PLATFORM_CHECK_REGISTRY_URL: 'https://registry.example.com',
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

const buildRegistryObjects = (checkedPackages: CheckedPackage[]): Map<string, Buffer> =>
{
  const { build, proofKit } = getCompilerArchives(listedToolchain);
  const archives = proofKit === null ? [build] : [build, proofKit];

  return new Map([
    ...checkedPackages.map((entry) => [buildTarballKey(entry.name, entry.version), entry.tarball] as const),
    ...archives.map((archive) => [buildCompilerArchiveKey(archive), toolchainArchives[archive.kind]] as const),
  ]);
};

const loadEnvNames = async (programFolderPath: string): Promise<string[]> =>
{
  const text = await readFile(join(programFolderPath, 'env'), 'utf8');
  // The shell sets these itself.
  const shellNames = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

  return text.split('\n')
    .map((line) => line.split('=')[0] ?? '')
    .filter((name) => name !== '' && !shellNames.has(name))
    .toSorted();
};

const loadJob = async (programFolderPath: string): Promise<ProverJob | null> =>
{
  if (!(await readdir(programFolderPath)).includes('arguments'))
  {
    return null;
  }

  const [commandName, jobFilePath] = (await readFile(join(programFolderPath, 'arguments'), 'utf8')).split('\n');

  expect(commandName).toBe('prove');

  return proverJobSchema.parse(JSON.parse(await readFile(jobFilePath ?? '', 'utf8')));
};

const runSpecCheck = async (params: {
  // The line the prover process prints, as a value of JSON.
  output?: unknown;
  exitCode?: number;
  parserTarball?: Buffer;
  toolchainAnswer?: FakeRegistryAnswer;
  checkAnswer?: FakeRegistryAnswer;
  documentAnswer?: FakeRegistryAnswer;
  // Stands before the bucket of the registry.
  loadRegistryObject?: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad> | null;
  timeoutSeconds?: number;
  save?: CheckResultSave;
  processesEnd?: ChildProcessOutcome;
}): Promise<SpecRun> =>
{
  if (process.getuid === undefined || process.getgid === undefined)
  {
    throw new Error('The spec runs on a POSIX system, which has user ids.');
  }

  const programFolderPath = await createTemporaryFolder();
  const homeFolderPath = await createTemporaryFolder();
  const programPath = join(programFolderPath, 'program.sh');

  await writeFile(programPath, FAKE_PROGRAM_SCRIPT);
  await writeFile(
    join(programFolderPath, 'output'),
    `${JSON.stringify(params.output ?? { kind: 'answered', answer: acceptedAnswer })}\n`,
  );
  await writeFile(join(programFolderPath, 'exit'), String(params.exitCode ?? 0));

  const packages = await buildParserPackages();
  const parserTarball = params.parserTarball ?? packages.parser.tarball;
  const parser = { ...packages.parser, tarball: parserTarball, integrity: computeIntegrity(parserTarball) };
  const text = packages.text;
  const registryObjects = buildRegistryObjects([parser, text]);
  const registry = createFakeRegistry();

  registry.answerRoute('GET /api/v1/toolchain-list', [
    params.toolchainAnswer ?? buildJsonAnswer(200, { toolchains: [listedToolchain] }),
  ]);
  registry.answerRoute(
    `GET /api/v1/packages/acme__parser/versions/1.4.0/checks/${encodeURIComponent(COMPILER_KEY)}`,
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
  const logEntries: SpecLogEntry[] = [];
  let wasProverRunAtProcessesEnd: boolean | null = null;

  const end = await runPlatformCheck({
    environment: buildSpecEnvironment(params.timeoutSeconds ?? 3600),
    startedAtMs: STARTED_AT_MS,
    storage: {
      loadRegistryObject: (key, signal) =>
      {
        const bytes = registryObjects.get(key);
        const load: RegistryObjectLoad = bytes === undefined
          ? { kind: 'failed', reason: 'NoSuchKey' }
          : { kind: 'found', body: Readable.from([bytes]) };

        return params.loadRegistryObject?.(key, signal) ?? Promise.resolve(load);
      },
      saveResultDocument: (document) =>
      {
        savedDocuments.push(document);

        return Promise.resolve(params.save ?? { kind: 'saved' });
      },
    },
    fetch: registry.fetch,
    // Setting the ids of the own user needs no root, so the spec runs the program as the user that runs the spec.
    checkerUser: { name: 'checker', uid: process.getuid(), gid: process.getgid(), home: homeFolderPath },
    pathVariable: process.env['PATH'] ?? '/usr/bin:/bin',
    programCommand: ['/bin/sh', programPath, programFolderPath],
    toolchainsFolderPath: await createTemporaryFolder(),
    bellVersion: versionSchema.parse('0.9.0'),
    endCheckerProcesses: async () =>
    {
      wasProverRunAtProcessesEnd = savedDocuments.length === 0
        && (await readdir(programFolderPath)).includes('arguments');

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
    logEntries: logEntries,
    job: await loadJob(programFolderPath),
    wasProverRunAtProcessesEnd: wasProverRunAtProcessesEnd,
    programFolderPath: programFolderPath,
    homeFolderPath: homeFolderPath,
  };
};

const buildSavedDocument = (answer: unknown): unknown =>
{
  return { formatVersion: 2, ...checkIdentity, provenance: provenance, answer: answer };
};

const buildNoVerdictDocument = (reason: unknown): unknown =>
{
  return buildSavedDocument({ state: 'undecided', cause: { kind: 'no-verdict', message: reason } });
};

afterEach(async () =>
{
  vi.unstubAllEnvs();
  await removeTemporaryFolders();
});

describe('runPlatformCheck', () =>
{
  it('hands the listed versions and the toolchain to the prover process, and saves its answer', async () =>
  {
    const run = await runSpecCheck({});
    const job = run.job;

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(job?.rootName).toBe(parserName);
    expect(job?.packages.map((entry) => `${entry.name} ${entry.version}`)).toEqual([
      'core_text 2.0.1',
      'acme__parser 1.4.0',
    ]);
    expect(job?.toolchain.integrities).toEqual(integrities);
    expect(await readFile(join(job?.toolchain.folderPath ?? '', 'VERSION'), 'utf8')).toBe('version 0.1.0-preview.3\n');
    expect(job?.proofDeadlineMs).toBe(STARTED_AT_MS + 3_560_000);
    expect(await readdir(run.homeFolderPath)).toEqual(['job.json', 'tarballs', 'tmp', 'work']);
  });

  it('ends the processes of the user after the prover process and before the save, and logs its steps', async () =>
  {
    const run = await runSpecCheck({});

    expect(run.wasProverRunAtProcessesEnd).toBe(true);
    expect(run.logEntries).toEqual([
      { event: 'step-ended', facts: { step: 'toolchain', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'tarballs', durationMs: 0 } },
      { event: 'prover-stderr', facts: { line: 'a line of the tool' } },
      { event: 'step-ended', facts: { step: 'proof', durationMs: 0 } },
      { event: 'check-answered', facts: { state: 'accepted', cause: 'proved' } },
      { event: 'result-saved', facts: { state: 'accepted' } },
    ]);
  });

  it('gives the prover process an allowlisted env, no stdin, and no credential, and logs none', async () =>
  {
    const credential = 'spec-credential-7f3a';

    vi.stubEnv('AWS_SECRET_ACCESS_KEY', credential);
    vi.stubEnv('AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', `/v2/credentials/${credential}`);

    const run = await runSpecCheck({});
    const givenTexts = await Promise.all([
      ...['arguments', 'env', 'stdin'].map((fileName) => readFile(join(run.programFolderPath, fileName), 'utf8')),
      readFile(join(run.homeFolderPath, 'job.json'), 'utf8'),
    ]);

    expect(await loadEnvNames(run.programFolderPath)).toEqual(['HOME', 'LANG', 'PATH', 'TMPDIR', 'USER']);
    expect(givenTexts[2]).toBe('');
    expect(givenTexts.join('\n')).not.toContain(credential);
    expect(JSON.stringify(run.logEntries)).not.toContain(credential);
  });

  it('hands on a tarball of the listed integrity that is no archive, since the runner opens none', async () =>
  {
    const run = await runSpecCheck({ parserTarball: Buffer.from('no archive') });

    expect(run.job?.packages.map((entry) => entry.name)).toContain(parserName);
    expect(run.end).toBe('result-saved');
  });

  it('takes no provenance from the prover process', async () =>
  {
    const run = await runSpecCheck({
      output: { kind: 'answered', answer: acceptedAnswer, provenance: { ...provenance, bellVersion: '9.9.9' } },
    });

    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
  });

  it('names the timeout of the check where the prover process ran out of time', async () =>
  {
    const run = await runSpecCheck({ output: { kind: 'timed-out' } });

    expect(run.savedDocuments).toEqual([
      buildSavedDocument({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } }),
    ]);
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; reason: string; }>([
    {
      title: 'the prover process names a fault',
      run: { output: { kind: 'failed', reason: 'the disk is full' } },
      reason: 'the disk is full',
    },
    {
      title: 'the prover process fails, whatever it printed',
      run: { exitCode: 1 },
      reason: 'the prover process exited with the code 1',
    },
    {
      title: 'the processes of the user did not end',
      run: { processesEnd: { kind: 'timed-out', exitCode: null } },
      reason: 'the end of the processes of the checker user was stopped by its timeout',
    },
  ])('saves undecided with its reason where $title', async (testCase) =>
  {
    const run = await runSpecCheck(testCase.run);

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([buildNoVerdictDocument(testCase.reason)]);
    expect(run.logEntries).toContainEqual({ event: 'check-undecided', facts: { reason: testCase.reason } });
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; reason: RegExp; }>([
    {
      title: 'the registry does not know the check',
      run: { checkAnswer: buildJsonAnswer(404, { code: 'not-found', message: 'No such check.', fix: 'Queue it.' }) },
      reason: /^the registry answered the check with the error not-found$/u,
    },
    {
      title: 'the check is of another version',
      run: { checkAnswer: buildJsonAnswer(200, { ...runningCheck, version: '1.5.0' }) },
      reason: /^the registry answered a check of another version or compiler$/u,
    },
    {
      title: 'the check does not run',
      run: { checkAnswer: buildJsonAnswer(200, { ...runningCheck, progress: 'queued' }) },
      reason: /^the check is queued, not running$/u,
    },
    {
      title: 'the registry does not know a package',
      run: { documentAnswer: buildJsonAnswer(404, { code: 'not-found', message: 'No such package.', fix: 'Look.' }) },
      reason: /^the registry answered a package of the check with the error not-found$/u,
    },
    {
      title: 'the registry lists no such version',
      run: { documentAnswer: buildJsonAnswer(200, { name: textName, owner: 'acme', versions: [] }) },
      reason: /^the registry lists no published version 2\.0\.1 of core_text$/u,
    },
    {
      title: 'an archive of the toolchain does not load',
      run: {
        loadRegistryObject: (key) =>
        {
          return key.startsWith('compilers/') ? Promise.resolve({ kind: 'failed', reason: 'AccessDenied' }) : null;
        },
      },
      reason: /^the archive of the toolchain could not be loaded: AccessDenied$/u,
    },
    {
      title: 'a tarball does not load',
      run: {
        loadRegistryObject: (key) =>
        {
          return key.startsWith('tarballs/') ? Promise.resolve({ kind: 'failed', reason: 'NoSuchKey' }) : null;
        },
      },
      reason: /^the tarball of core_text 2\.0\.1 could not be loaded: NoSuchKey$/u,
    },
    {
      title: 'a tarball is not the listed one',
      run: {
        loadRegistryObject: (key) =>
        {
          return key.startsWith('tarballs/')
            ? Promise.resolve({ kind: 'found', body: Readable.from([Buffer.from('another tarball')]) })
            : null;
        },
      },
      reason: /^the tarball of core_text 2\.0\.1 is not the listed one: .+/u,
    },
  ])('saves undecided, and starts no prover process, where $title', async (testCase) =>
  {
    const run = await runSpecCheck(testCase.run);

    expect(run.savedDocuments).toEqual([buildNoVerdictDocument(expect.stringMatching(testCase.reason))]);
    expect(run.job).toBeNull();
    expect(run.wasProverRunAtProcessesEnd).toBeNull();
  });

  it('saves timed-out for a load the hard stop aborts', async () =>
  {
    const run = await runSpecCheck({
      // The hard stop stands 30 s before the timeout.
      timeoutSeconds: 31,
      loadRegistryObject: (key, signal) =>
      {
        if (!key.startsWith('tarballs/'))
        {
          return null;
        }

        return new Promise((resolve) =>
        {
          signal.addEventListener('abort', () =>
          {
            resolve({ kind: 'failed', reason: 'AbortError' });
          });
        });
      },
    });

    expect(run.savedDocuments).toEqual([
      buildSavedDocument({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 31 } }),
    ]);
  });

  it.each([
    { title: 'does not answer the list', answer: UNREACHABLE_ANSWER, reason: 'registry-unreachable' },
    {
      title: 'lists the compiler without a proof kit',
      answer: buildJsonAnswer(200, {
        toolchains: [{ ...listedToolchain, archives: { ...listedToolchain.archives, proofKit: null } }],
      }),
      reason: 'the registry lists no toolchain with a proof kit for the compiler',
    },
  ])('saves nothing where the registry $title, since no answer has a provenance', async (testCase) =>
  {
    const run = await runSpecCheck({ toolchainAnswer: testCase.answer });

    expect(run.end).toBe('toolchain-not-listed');
    expect(run.savedDocuments).toEqual([]);
    expect(run.logEntries).toEqual([{ event: 'toolchain-not-listed', facts: { reason: testCase.reason } }]);
  });

  it('ends with result-not-saved for a failed save, and logs it', async () =>
  {
    const run = await runSpecCheck({ save: { kind: 'failed', reason: 'AccessDenied' } });

    expect(run.end).toBe('result-not-saved');
    expect(run.logEntries.at(-1)).toEqual({ event: 'result-not-saved', facts: { reason: 'AccessDenied' } });
  });
});
