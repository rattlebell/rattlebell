import type { ArtifactEntry } from '@rattlebell/contract/artifact-entry';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { EntryLeftOutReason } from './artifact-entry/handed-artifacts.ts';
import type { SpecHandedEntry } from './artifact-entry/handed-entries.fixtures.ts';
import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { SpecAssignment, SpecCheckEnd, SpecPackageCrates } from './run-platform-check.fixtures.ts';

import { basename, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { zstdDecompressSync } from 'node:zlib';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import {
  answerBytes,
  answerJson,
  answerRedirect,
  startSpecRegistry,
} from '@rattlebell/child-process/spec-registry.fixtures';
import { artifactEntryKeySchema, parseArtifactEntry, requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { buildJsonAnswer, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { CHECK_ASSIGNMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { entryLeftOutTexts } from './artifact-entry/handed-artifacts.ts';
import { buildSpecHandedEntry, getSpecArtifactUrl, waitForAbort } from './artifact-entry/handed-entries.fixtures.ts';
import {
  acceptedAnswer,
  buildCheckedPackage,
  buildParserPackages,
  checkIdentity,
  discardedAnswer,
  parserName,
  refusedAnswer,
  textName,
} from './checked-packages.fixtures.ts';
import {
  memberCheckPath,
  parserDownloadPath,
  runPrivateSpecCheck,
  SPEC_READ_TOKEN,
  SPEC_SOURCE_LINE,
} from './private-check.fixtures.ts';
import { buildSpecArtifactTexts } from './proof-folder.fixtures.ts';
import {
  buildCrateListLine,
  buildReportedProgram,
  compilerKey,
  listBuiltCrateNames,
  listFactsOf,
  listSavedTexts,
  runningCheck,
  runSpecCheck,
  specAssignmentUrl,
  STARTED_AT_MS,
} from './run-platform-check.fixtures.ts';
import { listedToolchain } from './spec-toolchain.fixtures.ts';

const integrities = getToolchainIntegrities(listedToolchain);

const provenance = {
  ...integrities,
  proofSystem: { name: 'cargo-rattle', methodVersion: 3 },
  bellVersion: '0.9.0',
};

const buildSavedDocument = (answer: unknown, fields: object = {}): unknown =>
{
  return { formatVersion: 2, ...checkIdentity, provenance: provenance, answer: answer, ...fields };
};

const buildNoVerdictDocument = (reason: unknown): unknown =>
{
  return buildSavedDocument({ state: 'undecided', cause: { kind: 'no-verdict', message: reason } });
};

afterEach(() =>
{
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('runPlatformCheck', () =>
{
  it('hands the listed versions and the toolchain to the prover process, and saves its answer', async () =>
  {
    const run = await runSpecCheck({});
    const job = run.prover?.job;

    expect(run.end).toBe('result-saved');
    expect(run.savedObjects.map((object) => object.path)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(run.crateList).toBeNull();
    expect(job?.rootName).toBe(parserName);
    expect(job?.packages.map((entry) => `${entry.name} ${entry.version}`)).toEqual([
      'core_text 2.0.1',
      'acme__parser 1.4.0',
    ]);
    expect(job?.toolchain.integrities).toEqual(integrities);
    expect(job?.builtCrates).toEqual([]);
    expect(run.prover?.toolchainVersionText).toBe('version 0.1.0-preview.3\n');
    expect(job?.proofDeadlineMs).toBe(STARTED_AT_MS + 3_560_000);
    expect(job?.timeoutSeconds).toBe(3600);
    expect(run.homeFileNames).toEqual(['job.json', 'tarballs', 'tmp', 'work']);
  });

  it('logs its steps, the lines of the prover process on stderr, and its answer', async () =>
  {
    const run = await runSpecCheck({});

    expect(run.logEntries).toEqual([
      { event: 'step-ended', facts: { step: 'toolchain', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'tarballs', durationMs: 0 } },
      { event: 'prover-stderr', facts: { line: 'a line of the tool' } },
      { event: 'step-ended', facts: { step: 'proof', durationMs: 0 } },
      { event: 'check-answered', facts: { state: 'accepted', cause: 'proved' } },
      { event: 'result-saved', facts: { state: 'accepted' } },
    ]);
  });

  it('gives the prover process no stdin and no credential, and logs none', async () =>
  {
    const credential = 'spec-credential-7f3a';

    vi.stubEnv('AWS_SECRET_ACCESS_KEY', credential);
    vi.stubEnv('AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', `/v2/credentials/${credential}`);

    const run = await runSpecCheck({});

    expect(run.prover?.stdinText).toBe('');
    expect(run.prover?.argumentsText).not.toContain(credential);
    expect(run.prover?.jobText).not.toContain(credential);
    expect(JSON.stringify(run.logEntries)).not.toContain(credential);
  });

  it('hands on a tarball of the listed integrity that is no archive, since the runner opens none', async () =>
  {
    const run = await runSpecCheck({ parserTarball: Buffer.from('no archive') });

    expect(run.prover?.job.packages.map((entry) => entry.name)).toContain(parserName);
    expect(run.end).toBe('result-saved');
  });

  it('saves the file of each proved program before the result, and lists it there with its size', async () =>
  {
    const programs = [buildReportedProgram('2048', 'a game'), buildReportedProgram('serve', 'a server')];
    const run = await runSpecCheck({
      outputFields: { programs: programs },
      programTexts: { 2048: 'a game', serve: 'a server', unreported: 'a file' },
    });

    expect(listSavedTexts(run)).toEqual([
      { path: 'programs/2048', text: 'a game' },
      { path: 'programs/serve', text: 'a server' },
    ]);
    expect(run.savedDocuments).toEqual([
      buildSavedDocument(acceptedAnswer, {
        programs: [{ ...programs[0], sizeBytes: 6 }, { ...programs[1], sizeBytes: 8 }],
      }),
    ]);
    expect(run.logEntries).toContainEqual({ event: 'step-ended', facts: { step: 'programs', durationMs: 0 } });
  });

  it('accepts a version whose programs it cannot save, names them as unsaved, and logs why', async () =>
  {
    const run = await runSpecCheck({
      outputFields: {
        programs: [buildReportedProgram('migrate', 'the proved bytes'), buildReportedProgram('serve', 'a server')],
      },
      programTexts: { migrate: 'other bytes', serve: 'a server' },
      refuseSave: (path) => path === 'programs/serve' ? 'AccessDenied' : null,
    });

    expect(run.end).toBe('result-saved');
    expect(listSavedTexts(run)).toEqual([]);
    expect(run.savedDocuments).toEqual([
      buildSavedDocument(acceptedAnswer, { unsavedPrograms: ['migrate', 'serve'] }),
    ]);
    expect(run.logEntries.filter((entry) => entry.event === 'program-not-saved')).toEqual([
      { event: 'program-not-saved', facts: { name: 'migrate', reason: 'its file is not the one the proof is of' } },
      { event: 'program-not-saved', facts: { name: 'serve', reason: 'its file could not be saved: AccessDenied' } },
    ]);
  });

  it('takes no provenance from the prover process', async () =>
  {
    const run = await runSpecCheck({
      outputFields: { provenance: { ...provenance, bellVersion: '9.9.9' } },
    });

    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
  });

  it('saves timed-out, and starts no prover process, where the hard stop leaves it no time', async () =>
  {
    // The hard stop stands 30 s before the timeout, and the prover process needs 2 s to stop.
    const run = await runSpecCheck({ timeoutSeconds: 32 });

    expect(run.savedDocuments).toEqual([
      buildSavedDocument({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 32 } }),
    ]);
    expect(run.prover).toBeNull();
  });

  it('saves timed-out for a prover process its timeout stops', async () =>
  {
    // The 30 s of the hard stop and the 2 s the prover process needs to stop leave it 1 s.
    const run = await runSpecCheck({ timeoutSeconds: 33, exitCode: null });

    expect(run.prover).not.toBeNull();
    expect(run.savedDocuments).toEqual([
      buildSavedDocument({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 33 } }),
    ]);
  });

  it('logs each line the end of the processes prints to stderr, which says why it did not start', async () =>
  {
    const run = await runSpecCheck({
      onProcessesEnd: (_programsFolderPath, onStderrLine) =>
      {
        onStderrLine('a line of the end');

        return Promise.resolve();
      },
    });

    expect(run.logEntries).toContainEqual({ event: 'prover-stderr', facts: { line: 'a line of the end' } });
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; reason: string; }>([
    {
      title: 'the prover process answers no verdict',
      run: {
        answer: {
          state: 'undecided',
          cause: {
            kind: 'no-verdict',
            message: 'cargo-rattle was killed by the signal SIGKILL without a verdict',
          },
        },
      },
      reason: 'cargo-rattle was killed by the signal SIGKILL without a verdict',
    },
    {
      title: 'the prover process fails, whatever it printed',
      run: { exitCode: 1 },
      reason: 'the prover process exited with the code 1',
    },
  ])('saves undecided with its reason, and logs that once, where $title', async (testCase) =>
  {
    const run = await runSpecCheck(testCase.run);

    expect(run.end).toBe('result-saved');
    expect(run.savedDocuments).toEqual([buildNoVerdictDocument(testCase.reason)]);
    expect(run.logEntries.filter((entry) => entry.event === 'check-undecided')).toEqual([
      { event: 'check-undecided', facts: { reason: testCase.reason } },
    ]);
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; reason: RegExp; }>([
    {
      title: 'the registry does not know the check',
      run: { checkAnswer: buildJsonAnswer(404, { code: 'not-found', message: 'No such check.', fix: 'Queue it.' }) },
      reason: /^the registry answered the check with the error not-found$/u,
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
          return key.startsWith('compilers/') ? Promise.resolve({ success: false, error: 'AccessDenied' }) : null;
        },
      },
      reason: /^the archive of the toolchain could not be loaded: AccessDenied$/u,
    },
    {
      title: 'a tarball does not load',
      run: {
        loadRegistryObject: (key) =>
        {
          return key.startsWith('tarballs/') ? Promise.resolve({ success: false, error: 'NoSuchKey' }) : null;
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
            ? Promise.resolve({ success: true, value: Readable.from([Buffer.from('another tarball')]) })
            : null;
        },
      },
      reason: /^the tarball of core_text 2\.0\.1 is not the listed one: .+/u,
    },
  ])('saves undecided, and starts no prover process, where $title', async (testCase) =>
  {
    const run = await runSpecCheck(testCase.run);

    expect(run.savedDocuments).toEqual([buildNoVerdictDocument(expect.stringMatching(testCase.reason))]);
    expect(run.prover).toBeNull();
    expect(run.atProcessesEnd).toBeNull();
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
            resolve({ success: false, error: 'AbortError' });
          });
        });
      },
    });

    expect(run.savedDocuments).toEqual([
      buildSavedDocument({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 31 } }),
    ]);
  });

  it.each([
    {
      title: 'does not answer the list',
      answer: UNREACHABLE_ANSWER,
      reason: 'The registry did not answer at https://registry.example.com/api/v1/toolchain-list.',
    },
    {
      title: 'lists the compiler without a proof kit',
      answer: buildJsonAnswer(200, {
        toolchains: [{ ...listedToolchain, archives: { ...listedToolchain.archives, proofKit: null } }],
      }),
      reason: `the registry lists no toolchain with a proof kit for ${compilerKey}`,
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
    const run = await runSpecCheck({ refuseSave: () => 'AccessDenied' });

    expect(run.end).toBe('result-not-saved');
    expect(run.logEntries.at(-1)).toEqual({ event: 'result-not-saved', facts: { reason: 'AccessDenied' } });
  });
});

const listArtifactPaths = (...crateNames: string[]): string[] =>
{
  return crateNames.flatMap((crateName) =>
  {
    return requiredArtifactKinds.proof.map((kind) => `artifacts/${crateName}.${kind}.zst`);
  });
};

const listSavedPaths = (run: SpecCheckEnd): string[] =>
{
  return run.savedObjects.map((object) => object.path);
};

const loadSavedEntry = (run: SpecCheckEnd): { bytes: Buffer; entry: ArtifactEntry; } =>
{
  const saved = run.savedObjects.find((object) => object.path === 'artifacts/entry.json');

  if (saved === undefined)
  {
    throw new Error(`The run saved no entry: ${JSON.stringify(run.logEntries)}`);
  }

  const entry = parseArtifactEntry(saved.bytes.toString('utf8'));

  if (!entry.success)
  {
    throw new Error(`The run saved a faulty entry: ${JSON.stringify(entry.error)}`);
  }

  return { bytes: saved.bytes, entry: entry.value };
};

const listEntryFaults = (run: SpecCheckEnd): unknown[] =>
{
  return run.logEntries.filter((entry) => entry.event === 'artifact-entry-not-saved').map((entry) => entry.facts);
};

const textCrates: SpecPackageCrates = ['core_text', { core_text: [] }];
const parserCrates: SpecPackageCrates = ['acme__parser', { acme__parser: ['core_text'] }];

describe('runPlatformCheck that saves the artifacts', () =>
{
  it('saves the programs, then each file and the document of the entry, and names that in the result, its last save', async () =>
  {
    const run = await runSpecCheck({
      savesArtifacts: true,
      outputFields: { programs: [buildReportedProgram('serve', 'a server')] },
      programTexts: { serve: 'a server' },
    });
    const { bytes, entry } = loadSavedEntry(run);
    const parser = run.prover?.job.packages.find((checked) => checked.name === parserName);

    // The proof built files of core_text too, which belong to the entry of its own check.
    expect(listSavedPaths(run)).toEqual([
      'programs/serve',
      ...listArtifactPaths('acme__parser'),
      'artifacts/entry.json',
      'result.json',
    ]);
    expect(run.savedDocuments).toEqual([
      buildSavedDocument(acceptedAnswer, {
        programs: [{ ...buildReportedProgram('serve', 'a server'), sizeBytes: 8 }],
        artifactEntry: { integrity: computeIntegrity(bytes), sizeBytes: bytes.length },
      }),
    ]);
    expect(entry.inputs).toMatchObject({
      ...checkIdentity,
      integrity: parser?.integrity,
      packagesBelow: { core_text: { version: '2.0.1' } },
    });
    expect(run.logEntries.map(({ event, facts }) => event === 'step-ended' ? facts['step'] : event)).toEqual([
      'toolchain',
      'tarballs',
      'crate-list-stderr',
      'crates',
      'prover-stderr',
      'proof',
      'check-answered',
      'programs',
      'artifacts',
      'result-saved',
    ]);
  });

  it('lists the crates as the prover process runs: over its job, as its user, and with no more in its environment', async () =>
  {
    const run = await runSpecCheck({ savesArtifacts: true });

    expect(run.crateList?.argumentsText.split('\n')[0]).toBe('list-crates');
    expect(run.crateList).toMatchObject({
      uid: run.prover?.uid,
      gid: run.prover?.gid,
      stdinText: '',
      jobText: run.prover?.jobText,
      variableNames: run.prover?.variableNames,
    });
  });

  it('holds each internal crate of the version, reached or not, and none of a package below', async () =>
  {
    const run = await runSpecCheck({
      savesArtifacts: true,
      crateListLines: [
        buildCrateListLine(
          ['core_text', { core_text___table: [], core_text: ['core_text___table'] }],
          ['acme__parser', {
            acme__parser___codec: ['core_text'],
            acme__parser: ['core_text', 'acme__parser___codec'],
            acme__parser___bench: ['core_text', 'acme__parser'],
          }],
        ),
      ],
      artifactTexts: buildSpecArtifactTexts(
        ['core_text', 'core_text___table', 'acme__parser', 'acme__parser___codec', 'acme__parser___bench'],
        requiredArtifactKinds.proof,
      ),
    });

    expect(listSavedPaths(run).toSorted()).toEqual([
      ...listArtifactPaths('acme__parser', 'acme__parser___codec', 'acme__parser___bench'),
      'artifacts/entry.json',
      'result.json',
    ].toSorted());
  });

  it('keeps the key, whatever the prover process prints and writes', async () =>
  {
    const run = await runSpecCheck({ savesArtifacts: true });
    const parserTexts = buildSpecArtifactTexts(['acme__parser'], requiredArtifactKinds.proof)['acme__parser'];
    const otherRun = await runSpecCheck({
      savesArtifacts: true,
      artifactTexts: { acme__parser: { ...parserTexts, rti: 'another text' } },
      outputFields: { key: '3c'.repeat(32), packages: [], provenance: { ...provenance, bellVersion: '9.9.9' } },
      stderrLine: 'another line',
    });
    const { entry } = loadSavedEntry(run);
    const { entry: otherEntry } = loadSavedEntry(otherRun);

    expect(otherEntry.artifacts).not.toEqual(entry.artifacts);
    expect(otherEntry.key).toBe(entry.key);
    expect(otherEntry.inputs).toEqual(entry.inputs);
  });

  it.each<{ title: string; refuseSave: (path: string) => string | null; }>([
    { title: 'is refused', refuseSave: (path) => path === 'artifacts/entry.json' ? 'AccessDenied' : null },
    {
      title: 'throws',
      refuseSave: (path) =>
      {
        if (path === 'artifacts/entry.json')
        {
          throw new TypeError('a fault nobody expected');
        }

        return null;
      },
    },
  ])('accepts a version whose entry does not stand whole, and names none, where its save $title', async (testCase) =>
  {
    const run = await runSpecCheck({ savesArtifacts: true, refuseSave: testCase.refuseSave });
    const reason: unknown = expect.any(String);

    expect(run.end).toBe('result-saved');
    expect(listSavedPaths(run)).toEqual([...listArtifactPaths('acme__parser'), 'result.json']);
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(listEntryFaults(run)).toEqual([{ reason: reason }]);
  });

  it.each<{ title: string; answer: CheckAnswer; }>([
    {
      title: 'refused for a goal',
      answer: {
        state: 'refused',
        cause: {
          kind: 'goals-unproved',
          goals: [{
            place: { path: 'src/lib.rt', line: 1, column: 1 },
            functionName: 'acme__parser::parse',
            message: 'a goal',
          }],
          goalCount: 1,
        },
      },
    },
    {
      title: 'refused since the compiler rejects its source',
      answer: { state: 'refused', cause: { kind: 'source-rejected', message: 'no such name', place: null } },
    },
    { title: 'undecided', answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'the disk is full' } } },
  ])('saves the result alone of a version that is $title, and logs nothing of an entry', async ({ answer }) =>
  {
    const run = await runSpecCheck({ savesArtifacts: true, answer: answer });

    expect(run.crateList).not.toBeNull();
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([buildSavedDocument(answer)]);
    expect(listEntryFaults(run)).toEqual([]);
  });

  it('logs nothing of a failed crate list for a version that is not accepted', async () =>
  {
    const answer: CheckAnswer = { state: 'undecided', cause: { kind: 'no-verdict', message: 'the disk is full' } };
    const run = await runSpecCheck({ savesArtifacts: true, answer: answer, crateListExitCode: 1 });

    expect(run.savedDocuments).toEqual([buildSavedDocument(answer)]);
    expect(listEntryFaults(run)).toEqual([]);
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; reason: string; }>([
    {
      title: 'fails',
      run: { crateListExitCode: 1 },
      reason: 'the process of the crate list exited with the code 1',
    },
    {
      title: 'prints two lines',
      run: { crateListLines: [buildCrateListLine(textCrates, parserCrates), 'hello'] },
      reason: 'the process of the crate list printed 2 lines, not one',
    },
    {
      title: 'leaves a package out',
      run: { crateListLines: [buildCrateListLine(parserCrates)] },
      reason: 'the crate list leaves out core_text',
    },
  ])('accepts a version without an entry, logs why once, and clears up after a list that $title', async (testCase) =>
  {
    const run = await runSpecCheck({ savesArtifacts: true, ...testCase.run });

    expect(run.prover?.temporaryNames).toEqual([]);
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(listEntryFaults(run)).toEqual([{ reason: testCase.reason }]);
  });

  it('clears what the crate list left before the prover process starts', async () =>
  {
    const run = await runSpecCheck({ savesArtifacts: true });

    expect(run.crateList?.temporaryNames).toEqual([]);
    expect(run.prover?.temporaryNames).toEqual([]);
  });

  it('goes straight to the proof, and skips the entry, for a check less than a minute from its hard stop', async () =>
  {
    // The hard stop stands 30 s before the timeout.
    const run = await runSpecCheck({ savesArtifacts: true, timeoutSeconds: 89 });

    expect(run.crateList).toBeNull();
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(listEntryFaults(run)).toEqual([{ reason: 'the hard stop leaves the entry no time' }]);
  });

  it('starts neither the crate list nor the prover process where the hard stop leaves them no time', async () =>
  {
    const run = await runSpecCheck({ savesArtifacts: true, timeoutSeconds: 32 });

    expect(run.savedDocuments).toEqual([
      buildSavedDocument({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 32 } }),
    ]);
    expect(run.crateList).toBeNull();
    expect(run.prover).toBeNull();
    expect(listEntryFaults(run)).toEqual([]);
  });

  it('logs that a private check saved no entry without the reason, which could name a package', async () =>
  {
    const run = await runPrivateSpecCheck({
      savesArtifacts: true,
      crateListLines: [buildCrateListLine(textCrates, parserCrates)],
    });

    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(run.logEntries).toEqual([
      { event: 'step-ended', facts: { step: 'toolchain', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'tarballs', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'crates', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'proof', durationMs: 0 } },
      { event: 'check-answered', facts: { state: 'accepted' } },
      { event: 'artifact-entry-not-saved', facts: {} },
      { event: 'result-saved', facts: { state: 'accepted' } },
    ]);
  });

  it('saves the entry of a private package over a private and a public one', async () =>
  {
    const run = await runPrivateSpecCheck({ savesArtifacts: true });
    const { entry } = loadSavedEntry(run);

    expect(Object.keys(entry.inputs.packagesBelow).toSorted()).toEqual(['acme__grammar', 'core_text']);
    expect(listSavedPaths(run)).toEqual([
      ...listArtifactPaths('acme__parser'),
      'artifacts/entry.json',
      'result.json',
    ]);
  });
});

const grammarName = packageNameSchema.parse('acme__grammar');

// acme__parser over core_text and acme__grammar, so a run can leave the entry of one out and take the other.
const buildHandedPackages = (): CheckedPackage[] =>
{
  const { parser, text } = buildParserPackages();
  const dependencies = { [textName]: '^2.0.0', [grammarName]: '^0.3.0' };

  return [
    buildCheckedPackage({ name: parser.name, version: parser.version, dependencies: dependencies }),
    buildCheckedPackage({ name: grammarName, version: versionSchema.parse('0.3.0'), dependencies: {} }),
    text,
  ];
};

const runHandedSpecCheck = (params: Parameters<typeof runSpecCheck>[0]): ReturnType<typeof runSpecCheck> =>
{
  return runSpecCheck({ packages: buildHandedPackages(), assignment: {}, ...params });
};

// Changes the entry of core_text alone.
const changeTextEntry = (
  change: (entry: SpecHandedEntry, plan: ArtifactEntryPlan) => SpecHandedEntry,
): SpecAssignment =>
{
  return { changeEntry: (entry, plan) => plan.inputs.name === textName ? change(entry, plan) : entry };
};

const discardedDocument = buildSavedDocument(discardedAnswer);

describe('runPlatformCheck that is handed entries', () =>
{
  it('hands the prover process the files of each package below the version, and its answer stands', async () =>
  {
    const run = await runHandedSpecCheck({});
    const builtCrates = run.prover?.job.builtCrates ?? [];

    expect(listBuiltCrateNames(run).toSorted()).toEqual(['acme__grammar', 'core_text']);

    for (const crate of builtCrates)
    {
      const texts = buildSpecArtifactTexts([crate.name], requiredArtifactKinds.proof)[crate.name];
      const fileNames = requiredArtifactKinds.proof.map((kind) => `${crate.name}.${kind}`);
      const spooledFiles = run.homeFiles.filter((file) => dirname(file.path) === crate.folderPath);

      expect(Object.keys(crate.files).toSorted()).toEqual(fileNames.toSorted());
      expect(spooledFiles.map((file) => [basename(file.path), zstdDecompressSync(file.bytes).toString()]).toSorted())
        .toEqual(Object.entries(texts ?? {}).map(([kind, text]) => [`${crate.name}.${kind}.zst`, text]).toSorted());
      expect(crate.assumed).toEqual({ functionNames: [`${crate.name}::getpid`], isComplete: true });
    }

    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(run.logEntries.map(({ event, facts }) => event === 'step-ended' ? facts['step'] : event)).toEqual([
      'toolchain',
      'tarballs',
      'crate-list-stderr',
      'crates',
      'entries',
      'entries-taken',
      'prover-stderr',
      'proof',
      'check-answered',
      'result-saved',
    ]);
    expect(listFactsOf(run, 'entries-taken')).toEqual([
      { packages: builtCrates.map((crate) => crate.name), count: 2 },
    ]);
  });

  it('takes its run from the assignment, and asks the registry for none', async () =>
  {
    const run = await runHandedSpecCheck({});
    const otherRun = await runSpecCheck({ packages: buildHandedPackages() });

    expect(run.registryPaths.filter((path) => path.includes('/checks/'))).toEqual([]);
    expect(otherRun.registryPaths.filter((path) => path.includes('/checks/'))).toHaveLength(1);
    expect(run.prover?.job.packages.map((entry) => entry.name)).toEqual(
      otherRun.prover?.job.packages.map((entry) => entry.name),
    );
  });

  it('loads each file without a token, and lets no redirect of one through', async () =>
  {
    const run = await runHandedSpecCheck({});

    // The assignment, then the document and the files of each of two entries.
    expect(run.fileRequests).toHaveLength(1 + 2 * (1 + requiredArtifactKinds.proof.length));
    expect(run.fileRequests.every((request) => request.authorization === null)).toBe(true);
    expect(run.fileRequests.every((request) => request.redirect === 'error')).toBe(true);
  });

  it('keeps the address of its assignment from each process of the checker user', async () =>
  {
    vi.stubEnv('PLATFORM_CHECK_ASSIGNMENT_URL', specAssignmentUrl);

    // Throws where a place of one of them holds a part of the address.
    const run = await runHandedSpecCheck({});

    expect(run.crateList).not.toBeNull();
    expect(run.prover).not.toBeNull();
  });

  it('runs as without an assignment where that hands it no entry', async () =>
  {
    const run = await runHandedSpecCheck({ assignment: { changeEntry: () => null } });
    const otherRun = await runSpecCheck({ packages: buildHandedPackages() });

    expect(run.crateList).toBeNull();
    expect(run.logEntries).toEqual(otherRun.logEntries);
    expect(run.homeFileNames).toEqual(otherRun.homeFileNames);
    expect(run.savedDocuments).toEqual(otherRun.savedDocuments);
    expect({ ...run.prover?.job, packages: null, toolchain: null, workFolderPath: null }).toEqual(
      { ...otherRun.prover?.job, packages: null, toolchain: null, workFolderPath: null },
    );
  });

  it.each<{ reason: EntryLeftOutReason; assignment: SpecAssignment; timeoutSeconds?: number; }>([
    {
      reason: 'other-key',
      assignment: changeTextEntry((_entry, plan) =>
      {
        return buildSpecHandedEntry({ ...plan, key: artifactEntryKeySchema.parse('3c'.repeat(32)) });
      }),
    },
    {
      reason: 'not-loaded',
      assignment: changeTextEntry((entry) => ({ ...entry, files: new Map() })),
    },
    {
      reason: 'hash-mismatch',
      assignment: changeTextEntry((entry) =>
      {
        const files = new Map(entry.files).set(getSpecArtifactUrl('core_text.rti'), Buffer.from('other bytes'));

        return { ...entry, files: files };
      }),
    },
    {
      reason: 'unreadable',
      assignment: changeTextEntry((_entry, plan) =>
      {
        return buildSpecHandedEntry(plan, (document) => ({ ...document, formatVersion: 99 }));
      }),
    },
    {
      reason: 'incomplete',
      assignment: changeTextEntry((entry) => ({ ...entry, handed: { ...entry.handed, artifactUrls: {} } })),
    },
    {
      reason: 'out-of-time',
      assignment: {
        answerFile: (url, signal) => url.includes('core_text') ? waitForAbort(url, signal) : null,
      },
      // The hard stop stands 30 s before the timeout, and the load has a tenth of the 15 s to it.
      timeoutSeconds: 45,
    },
  ])('makes a package itself whose entry is left out as $reason, and takes the other', async (testCase) =>
  {
    const run = await runHandedSpecCheck({
      assignment: testCase.assignment,
      timeoutSeconds: testCase.timeoutSeconds ?? 3600,
    });
    const event = testCase.reason === 'hash-mismatch' ? 'entry-hash-mismatch' : 'entry-left-out';

    expect(listBuiltCrateNames(run)).toEqual(['acme__grammar']);
    expect(run.homeFiles.filter((file) => file.path.includes('/entries/core_text/'))).toEqual([]);
    expect(listFactsOf(run, event)).toEqual([
      { name: 'core_text', version: '2.0.1', reason: entryLeftOutTexts[testCase.reason] },
    ]);
    expect(listFactsOf(run, 'entries-taken')).toEqual([{ packages: ['acme__grammar'], count: 1 }]);
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; reason: EntryLeftOutReason; }>([
    {
      title: 'the tool takes no built crate',
      run: { canTakeBuiltCrates: { success: true, value: false } },
      reason: 'tool-takes-none',
    },
    {
      title: 'the tool cannot be read',
      run: {
        canTakeBuiltCrates: {
          success: false,
          error: { code: 'not-found', message: 'The tool is missing.', fix: 'Install it.' },
        },
      },
      reason: 'tool-takes-none',
    },
    { title: 'the crate list fails', run: { crateListExitCode: 1 }, reason: 'no-crate-list' },
  ])('lets the answer stand as it is over no entry, where $title', async (testCase) =>
  {
    const run = await runHandedSpecCheck({ answer: refusedAnswer, ...testCase.run });
    const leftOutFacts = listFactsOf(run, 'entry-left-out');

    expect(listBuiltCrateNames(run)).toEqual([]);
    expect(leftOutFacts).toHaveLength(2);
    expect(leftOutFacts).toContainEqual({
      name: 'core_text',
      version: '2.0.1',
      reason: entryLeftOutTexts[testCase.reason],
    });
    expect(run.savedDocuments).toEqual([buildSavedDocument(refusedAnswer)]);
    expect(listFactsOf(run, 'proof-discarded')).toEqual([]);
    expect(listFactsOf(run, 'artifact-entry-not-saved')).toEqual([]);
  });

  it.each<{ title: string; run: Parameters<typeof runSpecCheck>[0]; facts: unknown; }>([
    {
      title: 'refused',
      run: { answer: refusedAnswer },
      facts: { state: 'refused', cause: 'goals-unproved', reason: JSON.stringify(refusedAnswer.cause) },
    },
    {
      title: 'undecided',
      run: { answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'the disk is full' } } },
      facts: {
        state: 'undecided',
        cause: 'no-verdict',
        reason: JSON.stringify({ kind: 'no-verdict', message: 'the disk is full' }),
      },
    },
    {
      title: 'dead',
      run: { exitCode: 1 },
      facts: {
        state: 'undecided',
        cause: 'no-verdict',
        reason: JSON.stringify({ kind: 'no-verdict', message: 'the prover process exited with the code 1' }),
      },
    },
  ])('throws a proof over entries away that ends $title, and says why in the log alone', async (testCase) =>
  {
    const run = await runHandedSpecCheck({ savesArtifacts: true, ...testCase.run });

    expect(listBuiltCrateNames(run)).toHaveLength(2);
    expect(run.end).toBe('result-saved');
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([discardedDocument]);
    expect(listFactsOf(run, 'proof-discarded')).toEqual([testCase.facts]);
    expect(listFactsOf(run, 'entries-taken')).toEqual([{ packages: listBuiltCrateNames(run), count: 2 }]);
    expect(listFactsOf(run, 'built-crate-mismatch-reported')).toEqual([]);
  });

  it('throws a proof over entries away that its timeout stops', async () =>
  {
    let nowMs = STARTED_AT_MS;
    const run = await runHandedSpecCheck({
      exitCode: null,
      now: () => nowMs,
      assignment: {
        answerFile: (url) =>
        {
          // Once an entry loads, the hard stop, 30 s before the timeout, leaves the prover process 1 s.
          nowMs = url === specAssignmentUrl ? nowMs : STARTED_AT_MS + 3_567_000;

          return null;
        },
      },
    });

    expect(listBuiltCrateNames(run)).toHaveLength(2);
    expect(run.savedDocuments).toEqual([discardedDocument]);
    expect(listFactsOf(run, 'proof-discarded')).toEqual([
      { state: 'undecided', cause: 'timed-out', reason: '{"kind":"timed-out","timeoutSeconds":3600}' },
    ]);
  });

  it('throws a proof over entries away that ends once the hard stop has passed, with the same answer', async () =>
  {
    const hardStop = new AbortController();

    // The first timeout a check sets is that of its hard stop.
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(hardStop.signal);

    const run = await runHandedSpecCheck({
      exitCode: 1,
      onProcessesEnd: () =>
      {
        hardStop.abort();

        return Promise.resolve();
      },
    });

    expect(hardStop.signal.aborted).toBe(true);
    expect(listBuiltCrateNames(run)).toHaveLength(2);
    expect(run.savedDocuments).toEqual([discardedDocument]);
    expect(listFactsOf(run, 'proof-discarded')).toEqual([
      {
        state: 'undecided',
        cause: 'no-verdict',
        reason: JSON.stringify({ kind: 'no-verdict', message: 'the prover process exited with the code 1' }),
      },
    ]);
  });

  it('logs the mismatch a prover process reports as its word alone, and not as one the runner found', async () =>
  {
    const run = await runHandedSpecCheck({
      answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'a built crate is another one' } },
      outputFields: { isBuiltCrateMismatch: true },
    });

    expect(listFactsOf(run, 'built-crate-mismatch-reported')).toEqual([{}]);
    expect(listFactsOf(run, 'entry-hash-mismatch')).toEqual([]);
    expect(listFactsOf(run, 'proof-discarded')).toHaveLength(1);
    expect(run.savedDocuments).toEqual([discardedDocument]);
  });

  it('saves the same entry of its own as a run without handed ones', async () =>
  {
    const run = await runHandedSpecCheck({ savesArtifacts: true });
    const otherRun = await runSpecCheck({ packages: buildHandedPackages(), savesArtifacts: true });

    expect(listBuiltCrateNames(run)).toHaveLength(2);
    expect(listSavedPaths(run)).toEqual(listSavedPaths(otherRun));
    expect(loadSavedEntry(run).entry).toEqual(loadSavedEntry(otherRun).entry);
  });

  it('saves no entry of its own where it is not asked to, and logs nothing of one', async () =>
  {
    const run = await runHandedSpecCheck({});

    expect(run.crateList).not.toBeNull();
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(listEntryFaults(run)).toEqual([]);
  });

  it.each<{ title: string; assignment: SpecAssignment; reason: string; }>([
    {
      title: 'is of another version',
      assignment: { runChanges: { version: '1.4.1' } },
      reason: 'the registry answered a check of another version or compiler',
    },
    {
      title: 'is of a check that does not run',
      assignment: { runChanges: { progress: 'queued' } },
      reason: 'the assignment of the check is not valid: run.progress: ',
    },
    {
      title: 'is no JSON',
      assignment: { text: 'no json' },
      reason: 'the assignment of the check is not valid: ',
    },
    {
      title: 'is too large',
      assignment: { text: ' '.repeat(CHECK_ASSIGNMENT_MAX_BYTES + 1) },
      reason: `the assignment of the check could not be loaded: it is larger than ${CHECK_ASSIGNMENT_MAX_BYTES} bytes`,
    },
    {
      title: 'gets no answer',
      assignment: { answerFile: (url) => Promise.reject(new TypeError(`fetch of ${url} failed`)) },
      reason:
        'the assignment of the check could not be loaded: the download got no answer, or one that sends it on to another address',
    },
    {
      title: 'is refused',
      assignment: {
        answerFile: (url) => Promise.resolve(new Response(`<Resource>${url}</Resource>`, { status: 403 })),
      },
      reason: 'the assignment of the check could not be loaded: the download was refused with the status 403',
    },
    {
      title: 'is not the one it was started with',
      assignment: { answerFile: (url) => url === specAssignmentUrl ? Promise.resolve(new Response('{}')) : null },
      reason: 'the assignment of the check is not the one the check was started with',
    },
  ])('saves undecided, and starts no process, where its assignment $title', async (testCase) =>
  {
    const run = await runHandedSpecCheck({ assignment: testCase.assignment });

    expect(run.savedDocuments).toEqual([buildNoVerdictDocument(expect.stringContaining(testCase.reason))]);
    expect(run.crateList).toBeNull();
    expect(run.prover).toBeNull();
  });

  const buildStepEntry = (step: string): unknown =>
  {
    return { event: 'step-ended', facts: { step: step, durationMs: 0 } };
  };

  it.each<{ title: string; run: Parameters<typeof runPrivateSpecCheck>[0]; entries: unknown[]; }>([
    {
      title: 'takes them',
      run: {},
      entries: [
        { event: 'check-answered', facts: { state: 'accepted' } },
        { event: 'result-saved', facts: { state: 'accepted' } },
      ],
    },
    {
      title: 'throws its proof away',
      run: {
        answer: {
          state: 'undecided',
          cause: { kind: 'no-verdict', message: 'acme__grammar.rti has another hash' },
        },
        outputFields: { isBuiltCrateMismatch: true },
      },
      entries: [
        { event: 'built-crate-mismatch-reported', facts: {} },
        { event: 'proof-discarded', facts: {} },
        { event: 'check-answered', facts: { state: 'undecided' } },
        { event: 'result-saved', facts: { state: 'undecided' } },
      ],
    },
  ])('names nothing in the log of a private check that $title', async (testCase) =>
  {
    const run = await runPrivateSpecCheck({ assignment: {}, ...testCase.run });

    expect(run.logEntries).toEqual([
      ...['toolchain', 'tarballs', 'crates', 'entries'].map(buildStepEntry),
      { event: 'entries-taken', facts: { count: 2 } },
      buildStepEntry('proof'),
      ...testCase.entries,
    ]);
  });

  it('names nothing in the log of a private check that leaves entries out', async () =>
  {
    const run = await runPrivateSpecCheck({
      assignment: changeTextEntry((entry) =>
      {
        const files = new Map(entry.files).set(getSpecArtifactUrl('core_text.rti'), Buffer.from('other bytes'));

        return { ...entry, files: files };
      }),
    });
    const otherRun = await runPrivateSpecCheck({ assignment: {}, canTakeBuiltCrates: { success: true, value: false } });

    expect(listFactsOf(run, 'entry-hash-mismatch')).toEqual([{}]);
    expect(listFactsOf(otherRun, 'entry-left-out')).toEqual([{}, {}]);
  });
});

describe('runPlatformCheck with a read token', () =>
{
  it('proves a private package over a private and a public one, and reads each where it stands', async () =>
  {
    const run = await runPrivateSpecCheck({});

    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(run.prover?.job.packages.map((entry) => `${entry.name} ${entry.version}`)).toEqual([
      'acme__grammar 0.3.0',
      'core_text 2.0.1',
      'acme__parser 1.4.0',
    ]);
    expect(run.bucketKeys.filter((key) => key.startsWith('tarballs/'))).toEqual(['tarballs/core_text/2.0.1.tgz']);
  });

  it('sends the token to the member routes alone, and names no private package on a public one', async () =>
  {
    const run = await runPrivateSpecCheck({});
    const memberRequests = run.registryRequests.filter((request) => request.path.startsWith('/api/v1/members/'));
    const publicRequests = run.registryRequests.filter((request) => !memberRequests.includes(request));

    expect(new Set(memberRequests.map((request) => request.authorization))).toEqual(
      new Set([`Bearer ${SPEC_READ_TOKEN}`]),
    );
    expect(publicRequests).toEqual([
      { path: '/api/v1/toolchain-list', authorization: null },
      { path: '/api/v1/packages/core_text/document', authorization: null },
    ]);
    expect(run.storageRequests.map((request) => request.authorization)).toEqual([null, null]);
  });

  it('logs the run, its steps, their times, and its state, and nothing the prover process printed', async () =>
  {
    const run = await runPrivateSpecCheck({
      stderrLine: `error at ${SPEC_SOURCE_LINE}`,
      outputFields: { programs: [buildReportedProgram('serve', 'a server')] },
      programTexts: { serve: 'other bytes' },
    });

    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer, { unsavedPrograms: ['serve'] })]);
    expect(run.logEntries).toEqual([
      { event: 'step-ended', facts: { step: 'toolchain', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'tarballs', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'proof', durationMs: 0 } },
      { event: 'check-answered', facts: { state: 'accepted' } },
      { event: 'step-ended', facts: { step: 'programs', durationMs: 0 } },
      { event: 'result-saved', facts: { state: 'accepted' } },
    ]);
  });

  it('keeps the reason of an undecided check, which can quote source, in the result document alone', async () =>
  {
    const reason = `the tool stopped at ${SPEC_SOURCE_LINE}`;
    const run = await runPrivateSpecCheck({
      answer: { state: 'undecided', cause: { kind: 'no-verdict', message: reason } },
    });

    expect(run.savedDocuments).toEqual([buildNoVerdictDocument(reason)]);
    expect(run.logEntries).toEqual([
      { event: 'step-ended', facts: { step: 'toolchain', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'tarballs', durationMs: 0 } },
      { event: 'step-ended', facts: { step: 'proof', durationMs: 0 } },
      { event: 'check-answered', facts: { state: 'undecided' } },
      { event: 'result-saved', facts: { state: 'undecided' } },
    ]);
  });

  it('follows no redirect of a member route, so its host gets no request', async () =>
  {
    const otherHost = await startSpecRegistry({});
    const run = await runPrivateSpecCheck({
      registryAnswers: { [memberCheckPath]: answerRedirect(`${otherHost.url}/check`) },
    });

    expect(otherHost.requests).toEqual([]);
    expect(run.savedDocuments).toEqual([
      buildNoVerdictDocument('the registry answered the check with the error registry-unreachable'),
    ]);
  });

  it('follows no redirect of a signed URL, and names no address', async () =>
  {
    const otherHost = await startSpecRegistry({});
    const run = await runPrivateSpecCheck({
      storageAnswers: { [parserDownloadPath]: answerRedirect(`${otherHost.url}/tarball`) },
    });

    expect(otherHost.requests).toEqual([]);
    expect(run.savedDocuments).toEqual([
      buildNoVerdictDocument(
        'the tarball of acme__parser 1.4.0 could not be loaded: the download got no answer, or one that sends it on to another address',
      ),
    ]);
  });

  it.each<{ title: string; run: Parameters<typeof runPrivateSpecCheck>[0]; }>([
    { title: 'an accepted check', run: {} },
    {
      title: 'a check whose download is refused',
      run: { storageAnswers: { [parserDownloadPath]: answerJson(403, '{}') } },
    },
    {
      title: 'a check whose tarball is another one',
      run: { storageAnswers: { [parserDownloadPath]: answerBytes(Buffer.from('another tarball')) } },
    },
  ])('puts neither the token nor a signature into the result document or the log of $title', async (testCase) =>
  {
    // Throws where one of them holds either.
    const run = await runPrivateSpecCheck(testCase.run);

    expect(run.end).toBe('result-saved');
  });
});
