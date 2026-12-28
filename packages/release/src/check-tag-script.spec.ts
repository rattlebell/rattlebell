import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reportReleaseTagCheck } from './check-tag-script.ts';

const previousExitCode = process.exitCode;
const previousGithubOutput = process.env['GITHUB_OUTPUT'];

let scratchDirectory: string;

beforeEach(async () =>
{
  scratchDirectory = await mkdtemp(join(tmpdir(), 'check-tag-script-'));
  process.exitCode = undefined;
});

afterEach(async () =>
{
  process.exitCode = previousExitCode;

  if (previousGithubOutput === undefined)
  {
    delete process.env['GITHUB_OUTPUT'];
  }
  else
  {
    process.env['GITHUB_OUTPUT'] = previousGithubOutput;
  }

  vi.restoreAllMocks();
  await rm(scratchDirectory, { recursive: true, force: true });
});

describe('reportReleaseTagCheck', () =>
{
  beforeEach(() =>
  {
    process.env['GITHUB_OUTPUT'] = join(scratchDirectory, 'output');
  });

  it('appends each step output to the file GITHUB_OUTPUT names', async () =>
  {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await reportReleaseTagCheck({ isReleasable: true, stepOutputs: { 'version': '0.2.0', 'dist-tag': 'latest' } });

    expect(await readFile(join(scratchDirectory, 'output'), 'utf8')).toBe('version=0.2.0\ndist-tag=latest\n');
    expect(consoleLog).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('prints each failure as an error annotation and exits with 1 for a refused tag', async () =>
  {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await reportReleaseTagCheck({
      isReleasable: false,
      failureLines: [
        'The tag spec-v0.2.0 names the version 0.2.0.',
        'The commit of the tag spec-v0.2.0 is not part of main.',
      ],
    });

    expect(consoleLog.mock.calls).toEqual([
      ['::error::The tag spec-v0.2.0 names the version 0.2.0.'],
      ['::error::The commit of the tag spec-v0.2.0 is not part of main.'],
    ]);
    expect(process.exitCode).toBe(1);
  });

  it('refuses the step outputs when GITHUB_OUTPUT names no file', async () =>
  {
    delete process.env['GITHUB_OUTPUT'];

    await expect(reportReleaseTagCheck({ isReleasable: true, stepOutputs: { version: '0.2.0' } }))
      .rejects.toThrow('GITHUB_OUTPUT names no file for the step outputs.');
  });
});
