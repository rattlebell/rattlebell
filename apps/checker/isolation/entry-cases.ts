import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { SpecHandedEntry } from '../src/artifact-entry/handed-entries.fixtures.ts';
import type { CheckerUser } from '../src/checker/user.ts';
import type { SpecAssignment, SpecCheckEnd } from '../src/run-platform-check.fixtures.ts';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { computeIntegrity, computeSizedIntegrity } from '@rattlebell/archive/integrity';
import {
  buildArtifactFileName,
  buildPackedArtifactFileName,
  requiredArtifactKinds,
} from '@rattlebell/contract/artifact-entry';
import { z } from 'zod';

import {
  buildSpecHandedEntry,
  putSpecArtifact,
  specAddressParts,
} from '../src/artifact-entry/handed-entries.fixtures.ts';
import { discardedAnswer, parserName, textName } from '../src/checked-packages.fixtures.ts';
import { buildCheckerHomePaths } from '../src/checker/user.ts';
import { buildSpecArtifactText } from '../src/proof-folder.fixtures.ts';
import {
  listBuiltCrateNames,
  listFactsOf,
  runSpecCheck,
  specAssignmentUrl,
} from '../src/run-platform-check.fixtures.ts';
import {
  CHECKER_BUNDLE_PATH,
  findChangeablePaths,
  loadCommandLines,
  PYTHON_PATH,
  runImageCommand,
} from './image-commands.ts';

const TEXT_FINDER_PATH = join(import.meta.dirname, 'find-texts.py');

const PERMISSION_DENIED_ENDING = ': Permission denied';

const HUGE_FILE_BYTES = 256 * 1024 * 1024;
const PROOF_FOLDER_MAX_BYTES = 1024 * 1024;

const foundPathsSchema = z.record(z.string(), z.array(z.string()));

// A check that takes the entry of core_text. Once its prover process has ended, and while all that the runner handed that
// one still stands, the probe runs commands as the same user, over the same home.
const runCheckWithProbe = async (
  user: CheckerUser,
  probeHome: (userOfCheck: CheckerUser) => Promise<void>,
): Promise<SpecCheckEnd> =>
{
  let probeCount = 0;
  const run = await runSpecCheck({
    processes: { kind: 'of-the-image', user: user },
    assignment: {},
    onProcessesEnd: async (programsFolderPath) =>
    {
      await probeHome({ ...user, home: dirname(dirname(programsFolderPath)) });
      probeCount += 1;
    },
  });

  assert.equal(probeCount, 1);
  assert.deepEqual(listBuiltCrateNames(run), [textName]);

  return run;
};

// By the text of the program, since the user may not read the repository.
const findTextPaths = async (user: CheckerUser, texts: Record<string, string>): Promise<Record<string, string[]>> =>
{
  const hexTexts = Object.entries(texts).map(([name, text]) => [name, Buffer.from(text).toString('hex')] as const);
  const lines = await loadCommandLines(user, [
    ...[PYTHON_PATH, '-I', '-c', await readFile(TEXT_FINDER_PATH, 'utf8')],
    JSON.stringify(Object.fromEntries(hexTexts)),
  ]);

  return foundPathsSchema.parse(JSON.parse(lines.join('\n')));
};

// A process of root with the address of the assignment in its environment, as the runner of a check is one. This process
// was started without it.
const startAddressHolder = async (): Promise<AsyncDisposable & { environmentPath: string; }> =>
{
  const holder = spawn('/bin/sleep', ['infinity'], {
    env: { PLATFORM_CHECK_ASSIGNMENT_URL: specAssignmentUrl },
    stdio: 'ignore',
  });

  await once(holder, 'spawn');

  return {
    environmentPath: `/proc/${holder.pid}/environ`,
    [Symbol.asyncDispose]: async () =>
    {
      holder.kill('SIGKILL');
      await once(holder, 'exit');
    },
  };
};

const holdAddressesHidden = async (user: CheckerUser): Promise<void> =>
{
  await using holder = await startAddressHolder();

  assert.ok((await readFile(holder.environmentPath, 'utf8')).includes(specAssignmentUrl));

  await runCheckWithProbe(user, async (userOfCheck) =>
  {
    // No name holds its part, since the arguments of the search hold the names.
    const namedParts = specAddressParts.map((part, i) => [`part ${i} of an address`, part] as const);
    const { 'the job': jobPaths, ...otherPaths } = await findTextPaths(userOfCheck, {
      ...Object.fromEntries(namedParts),
      // The controls, a file of root in the home and the environment of a process.
      'the job': `{"rootName":"${parserName}"`,
      'the environment': `\0USER=${user.name}\0`,
    });

    // The fake program keeps copies of the job outside the home.
    assert.ok(jobPaths?.includes(buildCheckerHomePaths(userOfCheck.home).jobFilePath));
    assert.deepEqual(otherPaths, {
      ...Object.fromEntries(namedParts.map(([name]) => [name, []])),
      'the environment': ['/proc/self/environ'],
    });
  });
};

const assertPermissionDenied = async (user: CheckerUser, command: string[]): Promise<void> =>
{
  const run = await runImageCommand({ user: user, command: command });

  assert.deepEqual(run.end, { kind: 'exited', exitCode: 1 });
  assert.ok(run.stderrLines.length > 0);
  assert.deepEqual(run.stderrLines.filter((line) => !line.endsWith(PERMISSION_DENIED_ENDING)), []);
};

const holdHandedFilesUnchangeable = async (user: CheckerUser): Promise<void> =>
{
  let homePath = '';
  const run = await runCheckWithProbe(user, async (userOfCheck) =>
  {
    const paths = buildCheckerHomePaths(userOfCheck.home);
    const ownFolderPaths = [paths.temporaryFolderPath, paths.workFolderPath];
    const handedPaths = [paths.entriesFolderPath, paths.jobFilePath, paths.tarballsFolderPath];
    const changeablePaths = await findChangeablePaths(userOfCheck, userOfCheck.home);
    const isBelowOwnFolder = (path: string): boolean => ownFolderPaths.some((folder) => path.startsWith(`${folder}/`));

    homePath = userOfCheck.home;
    assert.deepEqual(changeablePaths.filter((path) => !isBelowOwnFolder(path)), ownFolderPaths);

    for (const path of [...handedPaths, ...ownFolderPaths])
    {
      await assertPermissionDenied(userOfCheck, ['/bin/mv', '--no-target-directory', path, `${path}-moved`]);
    }

    for (const path of handedPaths)
    {
      await assertPermissionDenied(userOfCheck, ['/bin/rm', '--recursive', '--force', path]);
    }
  });
  const entryFilePaths = requiredArtifactKinds.proof.map((kind) =>
  {
    return `entries/${textName}/${buildPackedArtifactFileName(buildArtifactFileName(textName, kind))}`;
  });

  // Each of them stands where the runner put it.
  assert.deepEqual(
    run.homeFiles.map((file) => relative(homePath, file.path)).toSorted(),
    [...entryFilePaths, 'job.json', `tarballs/${parserName}.tgz`, `tarballs/${textName}.tgz`].toSorted(),
  );
};

// The program of the image, but that it takes crates with an empty tool, the one of the toolchain of the spec: the image
// holds no release, and the real program unpacks no built crate for a tool it was not written for.
const buildProgramForEmptyTool = async (): Promise<string> =>
{
  const programText = await readFile(CHECKER_BUNDLE_PATH, 'utf8');
  const changedText = programText.replace(
    /(?<=crateTakingToolIntegrity = integritySchema\.parse\(")[^"]+/u,
    computeIntegrity(Buffer.alloc(0)),
  );

  assert.notEqual(changedText, programText);

  return changedText;
};

const hugeFileName = buildArtifactFileName(textName, 'rti');
const hugeFileSizeBytes = Buffer.byteLength(buildSpecArtifactText(textName, 'rti'));

// Its document is true of the packed file and says the size of the small one it stands for.
const putHugeFile = (_entry: SpecHandedEntry, plan: ArtifactEntryPlan): SpecHandedEntry =>
{
  const packed = zstdCompressSync(Buffer.alloc(HUGE_FILE_BYTES));
  const changedEntry = buildSpecHandedEntry(plan, (document) =>
  {
    const artifacts = document.artifacts.map((artifact) =>
    {
      return artifact.kind === 'rti'
        ? { ...artifact, packed: computeSizedIntegrity(packed) }
        : artifact;
    });

    return { ...document, artifacts: artifacts };
  });

  return putSpecArtifact(changedEntry, hugeFileName, packed);
};

const holdUnpackedSize = async (user: CheckerUser): Promise<void> =>
{
  await using programFolder = await mkdtempDisposable(join(tmpdir(), 'rattlebell-checker-program-'));
  const programPath = join(programFolder.path, 'checker.mjs');

  await chmod(programFolder.path, 0o755);
  await writeFile(programPath, await buildProgramForEmptyTool());

  const runRealCheck = (assignment: SpecAssignment): Promise<SpecCheckEnd> =>
  {
    return runSpecCheck({
      processes: { kind: 'of-the-image', user: user },
      programCommand: [process.execPath, programPath],
      assignment: assignment,
    });
  };
  const findUnpackedSizeBytes = (run: SpecCheckEnd): number | undefined =>
  {
    return run.homeFiles.find((file) => file.path.endsWith(`/work/proof/built/${textName}/${hugeFileName}`))?.bytes
      .length;
  };

  // The control: the prover process unpacks the small file whole, and ends at the empty tool alone.
  const smallRun = await runRealCheck({});

  assert.equal(findUnpackedSizeBytes(smallRun), hugeFileSizeBytes);
  assert.deepEqual(listFactsOf(smallRun, 'built-crate-mismatch-reported'), []);
  assert.equal(listFactsOf(smallRun, 'proof-discarded').length, 1);

  const run = await runRealCheck({ changeEntry: putHugeFile });
  const homeBytes = run.homeFiles.reduce((sum, file) => sum + file.bytes.length, 0);
  const mismatchText =
    `rattlebell got more than the ${hugeFileSizeBytes} bytes expected of the file ${hugeFileName} of the built crate ${textName}.`;

  assert.deepEqual(listFactsOf(run, 'built-crate-mismatch-reported'), [{}]);
  assert.deepEqual(listFactsOf(run, 'proof-discarded'), [
    {
      state: 'undecided',
      cause: 'no-verdict',
      reason: JSON.stringify({ kind: 'no-verdict', message: mismatchText }),
    },
  ]);
  assert.ok((findUnpackedSizeBytes(run) ?? Infinity) <= hugeFileSizeBytes);
  assert.ok(homeBytes <= PROOF_FOLDER_MAX_BYTES, `${homeBytes} bytes stand in the home`);
  assert.deepEqual(run.savedDocuments.map((document) => document.answer), [discardedAnswer]);
};

// What the image promises of a check that is handed entries of earlier proofs, each case run as root in it.
export const entryCases: Record<string, (user: CheckerUser) => Promise<void>> = {
  'checker-finds-no-address-the-check-is-handed': holdAddressesHidden,
  'checker-can-neither-change-nor-replace-what-it-is-handed': holdHandedFilesUnchangeable,
  'no-file-of-an-entry-unpacks-to-more-than-its-document-says': holdUnpackedSize,
};
