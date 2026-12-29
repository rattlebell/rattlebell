import assert from 'node:assert/strict';
import { symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runPrivateSpecCheck, SPEC_READ_TOKEN, SPEC_SIGNATURE } from '../src/private-check.fixtures.ts';
import { loadSpecProgram, ownUid, programBytes } from '../src/proved-program.fixtures.ts';
import { buildReportedProgram, runSpecCheck } from '../src/run-platform-check.fixtures.ts';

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

    assert.deepEqual(run.atProcessesEnd, { hasProverRun: true, hasSavedDocument: false });
    assert.deepEqual(run.savedPrograms, [
      { name: 'serve', text: 'the bytes after the end', isAfterDocument: false },
    ]);
    assert.deepEqual(run.savedDocuments.map((document) => document.answer.state), ['accepted']);
  },
  'nothing-is-taken-while-processes-live-on': async () =>
  {
    const run = await runSpecCheck({
      outputFields: { programs: [buildReportedProgram('serve', 'a server')] },
      programTexts: { serve: 'a server' },
      processes: { kind: 'own', end: { kind: 'timed-out', exitCode: null } },
    });

    assert.deepEqual(run.savedPrograms, []);
    assert.deepEqual(run.savedDocuments.map((document) => document.answer), [
      {
        state: 'undecided',
        cause: {
          kind: 'no-verdict',
          message: 'the end of the processes of the checker user was stopped by its timeout',
        },
      },
    ]);
  },
  'no-link-is-taken-for-a-program': async () =>
  {
    // To the program itself, so nothing but the link stands against it.
    const loaded = await loadSpecProgram(async (filePath, folderPath) =>
    {
      await writeFile(join(folderPath, 'other'), programBytes);
      await symlink(join(folderPath, 'other'), filePath);
    });

    assert.deepEqual(loaded, { success: false, error: 'its file could not be read: ELOOP' });
  },
  // Such as one of root behind a link in the place of its folder.
  'no-file-of-another-owner-is-taken-for-a-program': async () =>
  {
    const loaded = await loadSpecProgram((filePath) => writeFile(filePath, programBytes), ownUid + 1);

    assert.deepEqual(loaded, { success: false, error: 'its file belongs to another user' });
  },
  'no-file-above-the-bound-is-taken-for-a-program': async () =>
  {
    const loaded = await loadSpecProgram(async (filePath) =>
    {
      await writeFile(filePath, programBytes);
      await truncate(filePath, 52_428_801);
    });

    assert.deepEqual(loaded, { success: false, error: 'its file has 52428801 bytes, not 1 to 52428800' });
  },
};
