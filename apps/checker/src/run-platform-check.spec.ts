import type { ArtifactEntry } from '@rattlebell/contract/artifact-entry';
import type { CheckAnswer } from '@rattlebell/contract/checks';

import type { SpecCheckEnd, SpecPackageCrates } from './run-platform-check.fixtures.ts';

import { Readable } from 'node:stream';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import {
  answerBytes,
  answerJson,
  answerRedirect,
  startSpecRegistry,
} from '@rattlebell/child-process/spec-registry.fixtures';
import { parseArtifactEntry, requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { buildJsonAnswer, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { acceptedAnswer, checkIdentity, parserName, textName } from './checked-packages.fixtures.ts';
import {
  memberCheckPath,
  parserDownloadPath,
  runPrivateSpecCheck,
  SPEC_READ_TOKEN,
  SPEC_SIGNATURE,
  SPEC_SOURCE_LINE,
} from './private-check.fixtures.ts';
import {
  buildCrateListLine,
  buildReportedProgram,
  buildSpecArtifactTexts,
  compilerKey,
  listSavedTexts,
  runningCheck,
  runSpecCheck,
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
      'prover-stderr',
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
        'core_text',
        'core_text___table',
        'acme__parser',
        'acme__parser___codec',
        'acme__parser___bench',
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
    const otherRun = await runSpecCheck({
      savesArtifacts: true,
      artifactTexts: {
        ...buildSpecArtifactTexts('acme__parser'),
        acme__parser: { ...buildSpecArtifactTexts('acme__parser')['acme__parser'], rti: 'another text' },
      },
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
      // The 30 s of the hard stop and the 2 s a process needs to stop leave it 1 s.
      title: 'times out',
      run: { crateListExitCode: null, timeoutSeconds: 33 },
      reason: 'the process of the crate list was stopped by its timeout',
    },
    {
      title: 'prints two lines',
      run: { crateListLines: [buildCrateListLine(textCrates, parserCrates), 'hello'] },
      reason: 'the process of the crate list printed 2 lines, not one',
    },
    {
      title: 'prints another package',
      run: { crateListLines: [buildCrateListLine(['acme__json', { acme__json: [] }], textCrates, parserCrates)] },
      reason: 'the crate list names acme__json twice, or the check does not name it',
    },
    {
      title: 'leaves a package out',
      run: { crateListLines: [buildCrateListLine(parserCrates)] },
      reason: 'the crate list leaves out core_text',
    },
    {
      title: 'names a package twice',
      run: { crateListLines: [buildCrateListLine(textCrates, textCrates, parserCrates)] },
      reason: 'the crate list names core_text twice, or the check does not name it',
    },
    {
      title: 'has another order',
      run: { crateListLines: [buildCrateListLine(parserCrates, textCrates)] },
      reason: 'the crate list does not end with acme__parser',
    },
    {
      title: 'prints something else',
      run: { crateListLines: ['no list'] },
      reason: 'the process of the crate list printed no crate list',
    },
  ])('accepts a version without an entry, and logs why once, where the crate list $title', async (testCase) =>
  {
    const run = await runSpecCheck({ savesArtifacts: true, ...testCase.run });

    expect(run.prover).not.toBeNull();
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([buildSavedDocument(acceptedAnswer)]);
    expect(listEntryFaults(run)).toEqual([{ reason: testCase.reason }]);
  });

  it('starts no prover process, and gives no verdict, while a process of the crate list lives on', async () =>
  {
    const run = await runSpecCheck({
      savesArtifacts: true,
      processes: {
        kind: 'own',
        endAfterCrateList: { kind: 'timed-out', exitCode: null },
        end: { kind: 'exited', exitCode: 0 },
      },
    });

    expect(run.crateList).not.toBeNull();
    expect(run.prover).toBeNull();
    expect(listSavedPaths(run)).toEqual(['result.json']);
    expect(run.savedDocuments).toEqual([
      buildNoVerdictDocument('the end of the processes of the checker user was stopped by its timeout'),
    ]);
    expect(listEntryFaults(run)).toEqual([]);
  });

  it('skips the entry of a check less than a minute from its hard stop', async () =>
  {
    // The hard stop stands 30 s before the timeout.
    const run = await runSpecCheck({ savesArtifacts: true, timeoutSeconds: 89 });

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

  it('follows no redirect of a signed URL, and names it without its signature', async () =>
  {
    const otherHost = await startSpecRegistry({});
    const run = await runPrivateSpecCheck({
      storageAnswers: { [parserDownloadPath]: answerRedirect(`${otherHost.url}/tarball`) },
    });

    expect(otherHost.requests).toEqual([]);
    expect(run.savedDocuments).toEqual([
      buildNoVerdictDocument(
        expect.stringMatching(
          /^the tarball of acme__parser 1\.4\.0 could not be loaded: the download at http:\/\/127\.0\.0\.1:\d+\/acme__parser\.tgz got no answer, or one that sends it on to another address$/u,
        ),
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
    const run = await runPrivateSpecCheck(testCase.run);
    const text = `${JSON.stringify(run.savedDocuments)}${JSON.stringify(run.logEntries)}`;

    expect(run.end).toBe('result-saved');
    expect(text).not.toContain(SPEC_READ_TOKEN);
    expect(text).not.toContain(SPEC_SIGNATURE);
  });
});
