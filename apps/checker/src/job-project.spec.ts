import type { ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';

import type { CheckedPackage } from './checked-packages.fixtures.ts';

import { readdir } from 'node:fs/promises';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';
import { buildSpecInternalCrate, buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';
import { describe, expect, it, vi } from 'vitest';

import {
  buildCheckedPackage,
  buildParserPackages,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { loadJobProject } from './job-project.ts';
import { createParserProverJob } from './prover-job.fixtures.ts';

vi.mock('@rattlebell/proof-system/proof-crate', { spy: true });

const loadSpecProject = async (packages: CheckedPackage[]): ReturnType<typeof loadJobProject> =>
{
  const job = await createParserProverJob(packages);

  return loadJobProject(job, job.workFolderPath);
};

describe('loadJobProject', () =>
{
  it('orders the packages, and unpacks them below the folder it is given alone', async () =>
  {
    const { parser, text } = buildParserPackages();
    const job = await createParserProverJob([parser, text]);
    const folderPath = await createTemporaryFolder();
    const project = await loadJobProject(job, folderPath);

    expect(project).toMatchObject({
      success: true,
      value: {
        crates: [
          { name: textName, folderPath: `${folderPath}/packages/core_text` },
          { name: parserName, folderPath: `${folderPath}/packages/acme__parser` },
        ],
      },
    });
    expect(await readdir(job.workFolderPath)).toEqual([]);
  });

  it('holds the internal crates of each package, and which ones its crates and programs use', async () =>
  {
    const dependency = buildCheckedPackage({
      name: textName,
      version: textVersion,
      dependencies: {},
      extraFiles: { 'src/trim.rt': 'use core_text___table::rows;\n', 'crates/table/src/lib.rt': '' },
    });
    const parser = buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [textName]: '^2.0.0' },
      extraFiles: {
        'crates/codec/src/lib.rt': '',
        'bins/serve/src/main.rt': 'use acme__parser___codec::decode;\n',
      },
    });

    expect(await loadSpecProject([parser, dependency])).toMatchObject({
      success: true,
      value: {
        crates: [
          {
            name: textName,
            usedCrateNames: ['core_text___table'],
            internalCrates: { found: [buildSpecInternalCrate('core_text___table')], faults: [] },
          },
          {
            name: parserName,
            usedCrateNames: [],
            internalCrates: { found: [buildSpecInternalCrate('acme__parser___codec')], faults: [] },
          },
        ],
        programs: { found: [buildSpecProgram('serve', ['acme__parser___codec'])], faults: [] },
      },
    });
  });

  it('holds a package inside the version under check as a fault, since it would read as proved', async () =>
  {
    const parser = buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: {},
      extraFiles: {
        'crates/codec/rattlebell.json': '{}',
        'crates/codec/src/lib.rt': '',
        'bins/serve/rattlebell.json': '{}',
        'bins/serve/src/main.rt': 'fn main() {}\n',
      },
    });

    expect(await loadSpecProject([parser])).toMatchObject({
      success: true,
      value: {
        crates: [
          {
            internalCrates: {
              found: [],
              faults: [expect.stringMatching(/^the folder "crates\/codec" holds a rattlebell\.json/u)],
            },
          },
        ],
        programs: {
          found: [],
          faults: [expect.stringMatching(/^the folder "bins\/serve" holds a rattlebell\.json/u)],
        },
      },
    });
  });

  it.each<{ part: ProofProjectUnread['part']; reason: string; }>([
    {
      part: 'internal-crates',
      reason: 'the internal crates of the tarball of acme__parser 1.4.0 could not be read: EIO',
    },
    { part: 'programs', reason: 'the programs of acme__parser 1.4.0 could not be read: EIO' },
  ])('fails where the system does not let it read the $part', async (testCase) =>
  {
    const parser = buildCheckedPackage({ name: parserName, version: parserVersion, dependencies: {} });

    vi.mocked(loadProofProject).mockImplementationOnce((params) =>
    {
      return Promise.resolve({ kind: 'unread', source: params.root, part: testCase.part, code: 'EIO' });
    });

    expect(await loadSpecProject([parser])).toEqual({ success: false, error: testCase.reason });
  });

  it('fails for a package of the check that nothing depends on', async () =>
  {
    const parser = buildCheckedPackage({ name: parserName, version: parserVersion, dependencies: {} });
    const { text } = buildParserPackages();

    expect(await loadSpecProject([parser, text])).toEqual({
      success: false,
      error: 'the check names core_text, which no package of it depends on',
    });
  });

  it.each([
    {
      title: 'another version',
      manifestChanges: { version: '1.5.0' },
      reason: 'the tarball of acme__parser 1.4.0 holds acme__parser 1.5.0',
    },
    {
      title: 'an invalid manifest',
      manifestChanges: { version: 'latest' },
      reason: 'the tarball of acme__parser 1.4.0 holds no valid rattlebell.json',
    },
  ])('fails for a tarball with $title', async (testCase) =>
  {
    const parser = buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: {},
      manifestChanges: testCase.manifestChanges,
    });

    expect(await loadSpecProject([parser])).toEqual({ success: false, error: testCase.reason });
  });

  it('fails for a tarball of another integrity', async () =>
  {
    const { parser, text } = buildParserPackages();
    const error: unknown = expect.stringMatching(/^the tarball of acme__parser 1\.4\.0 was not unpacked: .+/u);

    expect(await loadSpecProject([{ ...parser, tarball: text.tarball }, text])).toEqual({
      success: false,
      error: error,
    });
  });
});
