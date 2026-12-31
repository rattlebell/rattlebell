import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';

import type { CheckedPackage } from './checked-packages.fixtures.ts';

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runChildProcess } from '@rattlebell/child-process/child-process';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import {
  buildCheckedPackage,
  buildParserPackages,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { createParserProverJob } from './prover-job.fixtures.ts';
import { parseCrateList } from './prover-job.ts';

type SpecListing = {
  end: ChildProcessOutcome;
  stdoutLines: string[];
  stderrLines: string[];
  // What the command left in the two folders it could write to.
  leftNames: string[];
};

// Starts the command as the runner does, with a temporary folder of its own.
const listSpecCrates = async (
  packages: CheckedPackage[],
  options: { hasTemporaryFolder: boolean; } = { hasTemporaryFolder: true },
): Promise<SpecListing> =>
{
  const job = await createParserProverJob(packages);
  const folderPath = await createTemporaryFolder();
  const jobFilePath = join(folderPath, 'job.json');
  const temporaryFolderPath = join(folderPath, 'tmp');
  const lines = { stdout: Array<string>(), stderr: Array<string>() };

  await writeFile(jobFilePath, JSON.stringify(job));

  if (options.hasTemporaryFolder)
  {
    await mkdir(temporaryFolderPath);
  }

  const end = await runChildProcess({
    command: [process.execPath, join(import.meta.dirname, 'main.ts'), 'list-crates', jobFilePath],
    folderPath: folderPath,
    env: { TMPDIR: temporaryFolderPath },
    onLine: (stream, line) =>
    {
      lines[stream].push(line);
    },
    timeout: { afterMs: 20_000, graceMs: 1000 },
  });
  const temporaryNames = options.hasTemporaryFolder ? await readdir(temporaryFolderPath) : [];

  return {
    end: end,
    stdoutLines: lines.stdout,
    stderrLines: lines.stderr,
    leftNames: [...temporaryNames, ...await readdir(job.workFolderPath)],
  };
};

describe('list-crates', () =>
{
  it('prints one line with every crate of each package, the version under check last, and leaves no file', async () =>
  {
    const text = buildCheckedPackage({
      name: textName,
      version: textVersion,
      dependencies: {},
      // The main crate reaches table and not spare.
      extraFiles: {
        'src/trim.rt': 'use core_text___table::rows;\n',
        'crates/table/src/lib.rt': '',
        'crates/spare/src/lib.rt': '',
      },
    });
    const parser = buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [textName]: '^2.0.0' },
      extraFiles: {
        'src/read.rt': 'use acme__parser___codec::decode;\n',
        'crates/codec/src/lib.rt': '',
        'crates/bench/src/lib.rt': '',
        'bins/serve/src/main.rt': 'fn main() {}\n',
      },
    });
    const listing = await listSpecCrates([parser, text]);

    expect(listing).toMatchObject({ end: { kind: 'exited', exitCode: 0 }, stderrLines: [], leftNames: [] });
    expect(listing.stdoutLines.map(parseCrateList)).toEqual([
      {
        success: true,
        value: {
          packages: [
            {
              name: 'core_text',
              crates: [
                { name: 'core_text___table', dependencyNames: [] },
                { name: 'core_text', dependencyNames: ['core_text___table'] },
                { name: 'core_text___spare', dependencyNames: ['core_text'] },
              ],
            },
            {
              name: 'acme__parser',
              crates: [
                { name: 'acme__parser___codec', dependencyNames: ['core_text'] },
                { name: 'acme__parser', dependencyNames: ['core_text', 'acme__parser___codec'] },
                { name: 'acme__parser___bench', dependencyNames: ['core_text', 'acme__parser'] },
              ],
            },
          ],
        },
      },
    ]);
  });

  it.each([
    {
      title: 'an internal crate with a fault',
      packages: [
        buildCheckedPackage({
          name: parserName,
          version: parserVersion,
          dependencies: {},
          extraFiles: { 'crates/codec/rattlebell.json': '{}', 'crates/codec/src/lib.rt': '' },
        }),
      ],
      line: /^the internal crates of acme__parser 1\.4\.0 have faults: the folder "crates\/codec" holds a rattlebell/u,
    },
    {
      title: 'packages that make no project',
      packages: [buildParserPackages().parser],
      line: /^acme__parser depends on core_text, which the check does not name$/u,
    },
  ])('prints no list, and the fault as one line to stderr, for $title', async (testCase) =>
  {
    expect(await listSpecCrates(testCase.packages)).toEqual({
      end: { kind: 'exited', exitCode: 1 },
      stdoutLines: [],
      stderrLines: [expect.stringMatching(testCase.line)],
      leftNames: [],
    });
  });

  it('prints an error of the system as one line too', async () =>
  {
    const { parser, text } = buildParserPackages();
    const listing = await listSpecCrates([parser, text], { hasTemporaryFolder: false });

    expect(listing.end).toEqual({ kind: 'exited', exitCode: 1 });
    expect(listing.stderrLines).toEqual(['the packages could not be read: ENOENT']);
  });
}, 30_000);
