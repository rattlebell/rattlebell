import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { SpecHandedEntry } from '../src/artifact-entry/handed-entries.fixtures.ts';
import type { SpecCheckEnd, SpecCheckParams } from '../src/run-platform-check.fixtures.ts';

import assert from 'node:assert/strict';
import { rename, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildArtifactFileName, requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { specMainCrateName } from '@rattlebell/contract/artifact-entry.fixtures';

import { getSpecArtifactUrl, specAddressParts } from '../src/artifact-entry/handed-entries.fixtures.ts';
import { saveSpecEntry } from '../src/artifact-entry/save-artifact-entry.fixtures.ts';
import {
  acceptedAnswer,
  discardedAnswer,
  parserName,
  refusedAnswer,
  textName,
} from '../src/checked-packages.fixtures.ts';
import { runPrivateSpecCheck, SPEC_READ_TOKEN, SPEC_SIGNATURE } from '../src/private-check.fixtures.ts';
import { getSpecArtifactPath } from '../src/proof-folder.fixtures.ts';
import { loadSpecProgram, ownUid, programBytes } from '../src/proved-program.fixtures.ts';
import {
  buildReportedProgram,
  listBuiltCrateNames,
  listConfinedPlaces,
  listFactsOf,
  listSavedTexts,
  runSpecCheck,
} from '../src/run-platform-check.fixtures.ts';

const processesLiveOnEnd: ChildProcessOutcome = { kind: 'timed-out', exitCode: null };

const processesLiveOnAnswer: CheckAnswer = {
  state: 'undecided',
  cause: {
    kind: 'no-verdict',
    message: 'the end of the processes of the checker user was stopped by its timeout',
  },
};

const assertNoPlaceHolds = (run: SpecCheckEnd, secretTexts: string[]): void =>
{
  const places = listConfinedPlaces(run);

  for (const secretText of secretTexts)
  {
    assert.deepEqual(places.filter(({ bytes }) => bytes.includes(secretText)).map(({ place }) => place), []);
  }
};

// The size stays, so the hash alone tells the file from its own.
const changeLastByteOfInterface = (entry: SpecHandedEntry, plan: ArtifactEntryPlan): SpecHandedEntry =>
{
  const url = getSpecArtifactUrl(buildArtifactFileName(plan.inputs.name, 'rti'));
  const bytes = entry.files.get(url);

  assert.ok(bytes !== undefined);

  const changedBytes = Buffer.from(bytes);

  changedBytes.writeUInt8(changedBytes.readUInt8(bytes.length - 1) ^ 1, bytes.length - 1);

  return { ...entry, files: new Map(entry.files).set(url, changedBytes) };
};

type ChangeFile = (filePath: string, folderPath: string) => Promise<void>;

// What stands against a file the runner would take but for one thing.
const buildTakenFileCases = (params: {
  // As the names of the cases say it.
  subject: 'a-program' | 'an-artifact';
  // Changes such a file, and answers why the runner takes it no more; null where it does.
  findFault: (change: ChangeFile, ownerUid: number) => Promise<string | null>;
  maxBytes: number;
  faults: { link: string; owner: string; size: string; };
}): Record<string, () => Promise<void>> =>
{
  return {
    [`no-link-is-taken-for-${params.subject}`]: async () =>
    {
      // To the file itself.
      const fault = await params.findFault(async (filePath, folderPath) =>
      {
        await rename(filePath, join(folderPath, 'other'));
        await symlink(join(folderPath, 'other'), filePath);
      }, ownUid);

      assert.equal(fault, params.faults.link);
    },
    // Such as one of root behind a link in the place of its folder.
    [`no-file-of-another-owner-is-taken-for-${params.subject}`]: async () =>
    {
      assert.equal(await params.findFault(() => Promise.resolve(), ownUid + 1), params.faults.owner);
    },
    [`no-file-above-the-bound-is-taken-for-${params.subject}`]: async () =>
    {
      const fault = await params.findFault((filePath) => truncate(filePath, params.maxBytes + 1), ownUid);

      assert.equal(fault, params.faults.size);
    },
  };
};

// What the runner promises of each check, on any machine and without root. A name goes into the recipe, so a case that
// promises something else takes a new one.
export const runnerCases: Record<string, () => Promise<void>> = {
  'prover-gets-an-allowlisted-environment': async () =>
  {
    const run = await runSpecCheck({});

    assert.deepEqual(run.prover?.variableNames, ['HOME', 'LANG', 'PATH', 'TMPDIR', 'USER']);
  },
  'prover-gets-no-secret-of-a-private-check': async () =>
  {
    const run = await runPrivateSpecCheck({});

    assert.ok(run.prover !== null);

    // The control: the job file and the three tarballs are among what is searched.
    assert.equal(run.homeFiles.length, 4);
    assert.deepEqual(run.storageRequests.map((request) => request.path.includes(SPEC_SIGNATURE)), [true, true]);
    assertNoPlaceHolds(run, [SPEC_READ_TOKEN, SPEC_SIGNATURE]);
  },
  // Neither the process of the crate list nor the prover process.
  'no-process-of-checker-gets-an-address-the-check-is-handed': async () =>
  {
    const run = await runPrivateSpecCheck({ assignment: {} });

    assert.ok(run.crateList !== null);
    assert.ok(run.prover !== null);

    // The control: the files of two entries stand beside the job file and the three tarballs, and each came, as the
    // assignment did, from an address with all that is searched for.
    assert.equal(run.homeFiles.length, 4 + 2 * requiredArtifactKinds.proof.length);
    assert.equal(run.fileRequests.length, 1 + 2 * (1 + requiredArtifactKinds.proof.length));
    assert.ok(run.fileRequests.every(({ url }) => specAddressParts.every((part) => url.includes(part))));
    assertNoPlaceHolds(run, [...specAddressParts, SPEC_READ_TOKEN, SPEC_SIGNATURE]);
  },
  'nothing-of-a-proof-over-entries-is-taken-unless-it-is-accepted': async () =>
  {
    const program = buildReportedProgram('serve', 'a server');
    const handedRun: SpecCheckParams = { assignment: {}, savesArtifacts: true, programTexts: { serve: 'a server' } };
    const acceptedRun = await runSpecCheck({ ...handedRun, outputFields: { programs: [program] } });
    const otherEnds: { state: string; run: SpecCheckParams; }[] = [
      { state: 'refused', run: { answer: refusedAnswer } },
      // A report that no check takes, and that still names the program.
      { state: 'undecided', run: { answer: refusedAnswer, outputFields: { programs: [program] } } },
      { state: 'undecided', run: { exitCode: 1 } },
    ];

    // The control: each of these proofs leaves the files that an accepted one has the runner save.
    assert.deepEqual(listBuiltCrateNames(acceptedRun), [textName]);
    assert.deepEqual(listSavedTexts(acceptedRun).map(({ path }) => path), [
      'programs/serve',
      ...requiredArtifactKinds.proof.map((kind) => `artifacts/${parserName}.${kind}.zst`),
      'artifacts/entry.json',
    ]);

    for (const otherEnd of otherEnds)
    {
      const run = await runSpecCheck({ ...handedRun, ...otherEnd.run });

      assert.deepEqual(listBuiltCrateNames(run), [textName]);
      assert.deepEqual(listFactsOf(run, 'proof-discarded').map((facts) => facts['state']), [otherEnd.state]);
      assert.deepEqual(listSavedTexts(run), []);
      assert.deepEqual(run.savedDocuments.map((document) => document.answer), [discardedAnswer]);
    }
  },
  'no-file-of-an-entry-is-taken-with-another-hash': async () =>
  {
    const run = await runSpecCheck({ assignment: { changeEntry: changeLastByteOfInterface } });
    const unchangedRun = await runSpecCheck({ assignment: {} });

    assert.deepEqual(listBuiltCrateNames(unchangedRun), [textName]);

    // The prover process gets the package as every other one, to prove it itself, and its answer stands.
    assert.deepEqual(listBuiltCrateNames(run), []);
    assert.deepEqual(run.homeFiles.filter((file) => file.path.includes('/entries/')), []);
    assert.deepEqual(run.prover?.job.packages.map(({ name }) => name).toSorted(), [parserName, textName]);
    assert.deepEqual(run.savedDocuments.map((document) => document.answer), [acceptedAnswer]);
  },
  'processes-end-before-anything-is-taken': async () =>
  {
    const run = await runSpecCheck({
      outputFields: { programs: [buildReportedProgram('serve', 'the bytes after the end')] },
      programTexts: { serve: 'the bytes before the end' },
      onProcessesEnd: (programsFolderPath) => writeFile(join(programsFolderPath, 'serve'), 'the bytes after the end'),
    });

    assert.deepEqual(run.atProcessesEnd, { hasProverRun: true, hasSavedObject: false });
    assert.deepEqual(listSavedTexts(run), [{ path: 'programs/serve', text: 'the bytes after the end' }]);
    assert.deepEqual(run.savedDocuments.map((document) => document.answer.state), ['accepted']);
  },
  'nothing-is-taken-while-processes-live-on': async () =>
  {
    const run = await runSpecCheck({
      savesArtifacts: true,
      outputFields: { programs: [buildReportedProgram('serve', 'a server')] },
      programTexts: { serve: 'a server' },
      processes: { kind: 'own', end: processesLiveOnEnd },
    });

    assert.deepEqual(listSavedTexts(run), []);
    assert.deepEqual(run.savedDocuments.map((document) => document.answer), [processesLiveOnAnswer]);
  },
  // One of the crate list, which could take the prover process over.
  'no-prover-starts-while-processes-live-on': async () =>
  {
    const run = await runSpecCheck({
      savesArtifacts: true,
      processes: {
        kind: 'own',
        endAfterCrateList: processesLiveOnEnd,
        end: { kind: 'exited', exitCode: 0 },
      },
    });

    assert.ok(run.crateList !== null);
    assert.equal(run.prover, null);
    assert.deepEqual(listSavedTexts(run), []);
    assert.deepEqual(run.savedDocuments.map((document) => document.answer), [processesLiveOnAnswer]);
    assert.deepEqual(run.logEntries.filter((entry) => entry.event === 'artifact-entry-not-saved'), []);
  },
  ...buildTakenFileCases({
    subject: 'a-program',
    findFault: async (change, ownerUid) =>
    {
      const loaded = await loadSpecProgram(async (filePath, folderPath) =>
      {
        await writeFile(filePath, programBytes);
        await change(filePath, folderPath);
      }, ownerUid);

      return loaded.success ? null : loaded.error;
    },
    maxBytes: 52_428_800,
    faults: {
      link: 'its file could not be read: ELOOP',
      owner: 'its file belongs to another user',
      size: 'its file has 52428801 bytes, not 1 to 52428800',
    },
  }),
  ...buildTakenFileCases({
    subject: 'an-artifact',
    findFault: async (change, ownerUid) =>
    {
      const { saved, askedPaths } = await saveSpecEntry({
        leave: (proofFolderPath) =>
        {
          const filePath = getSpecArtifactPath({
            proofFolderPath: proofFolderPath,
            crateName: specMainCrateName,
            kind: 'rti',
          });

          return change(filePath, proofFolderPath);
        },
        ownerUid: ownerUid,
      });

      assert.deepEqual(askedPaths, []);

      return saved.success ? null : saved.error;
    },
    maxBytes: 17_179_869_184,
    faults: {
      link: 'acme__http.rti: its file could not be read: ELOOP',
      owner: 'acme__http.rti: its file belongs to another user',
      size: 'acme__http.rti: its file has 17179869185 bytes, not 0 to 17179869184',
    },
  }),
};
