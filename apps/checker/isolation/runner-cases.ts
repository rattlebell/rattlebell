import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';

import assert from 'node:assert/strict';
import { rename, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { specMainCrateName } from '@rattlebell/contract/artifact-entry.fixtures';

import { saveSpecEntry } from '../src/artifact-entry/save-artifact-entry.fixtures.ts';
import { runPrivateSpecCheck, SPEC_READ_TOKEN, SPEC_SIGNATURE } from '../src/private-check.fixtures.ts';
import { getSpecArtifactPath } from '../src/proof-folder.fixtures.ts';
import { loadSpecProgram, ownUid, programBytes } from '../src/proved-program.fixtures.ts';
import { buildReportedProgram, listSavedTexts, runSpecCheck } from '../src/run-platform-check.fixtures.ts';

const processesLiveOnEnd: ChildProcessOutcome = { kind: 'timed-out', exitCode: null };

const processesLiveOnAnswer: CheckAnswer = {
  state: 'undecided',
  cause: {
    kind: 'no-verdict',
    message: 'the end of the processes of the checker user was stopped by its timeout',
  },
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

    const inputs = [
      { place: 'its environment', bytes: Buffer.from(run.prover.environmentText) },
      { place: 'its arguments', bytes: Buffer.from(run.prover.argumentsText) },
      { place: 'its stdin', bytes: Buffer.from(run.prover.stdinText) },
      ...run.homeFiles.map((file) => ({ place: file.path, bytes: file.bytes })),
    ];

    // The control: the job file and the three tarballs are among what is searched.
    assert.equal(run.homeFiles.length, 4);
    assert.deepEqual(run.storageRequests.map((request) => request.path.includes(SPEC_SIGNATURE)), [true, true]);

    for (const secret of [SPEC_READ_TOKEN, SPEC_SIGNATURE])
    {
      assert.deepEqual(inputs.filter((input) => input.bytes.includes(secret)).map((input) => input.place), []);
    }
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
