import type { SourceLint } from '@rattlebell/contract/lint-command';

import { describe, expect, it } from 'vitest';

import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { createSpecInstalledCheckout } from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { lintTool } from './lint-tool.ts';

const place = { path: 'src/lib.rt', line: 2, column: 5 };
const contract: SourceLint = {
  name: 'always_true',
  level: 'warning',
  subject: 'contract',
  message: 'the clause says nothing',
  suggestion: 'say what the function gives a caller',
  place: place,
};
const warning: SourceLint = {
  name: 'dead_code',
  level: 'warning',
  subject: 'code',
  message: 'unused function',
  suggestion: null,
  place: null,
};
const denied: SourceLint = { ...warning, level: 'error', place: place };

const readLints = async (lints: SourceLint[], input: Record<string, unknown> = {}) =>
{
  const proofSystem = createSpecProofSystem({
    lintProject: () => Promise.resolve({ success: true, value: { kind: 'linted', lints: lints } }),
  });
  const { machine } = await createSpecInstalledCheckout(proofSystem);
  const answer = await runSpecTool({ machine: machine, tool: lintTool, input: input });

  expect(proofSystem.lintRuns).toHaveLength(1);
  expect(proofSystem.proofRuns).toEqual([]);

  return answer;
};

describe('lint', () =>
{
  it('keeps the message and suggestion together under untrusted', async () =>
  {
    expect(await readLints([contract])).toEqual({
      isError: false,
      document: {
        result: {
          projectName: 'app',
          group: null,
          counts: { contract: 1, code: 0, denied: 0 },
          exitStatus: 2,
          lints: [{
            name: 'always_true',
            level: 'warning',
            subject: 'contract',
            group: 'contract',
            place: place,
            untrusted: { message: contract.message, suggestion: contract.suggestion },
          }],
        },
        leftOut: [],
      },
    });
  });

  it('keeps the status of the whole project when the requested group is clean', async () =>
  {
    expect(await readLints([denied, warning], { group: 'contract' })).toMatchObject({
      isError: false,
      document: {
        result: { group: 'contract', exitStatus: 2, counts: { denied: 1, code: 1, contract: 0 }, lints: [] },
      },
    });
  });

  it('applies the group before the page and counts each finding once', async () =>
  {
    const lints = [contract, ...Array.from({ length: 50 }, () => warning), denied, { ...warning, name: 'last' }];
    const first = await readLints(lints, { group: 'code' });
    const last = await readLints(lints, { group: 'code', start: 50 });

    expect(first.document).toMatchObject({
      result: { counts: { denied: 1, code: 51, contract: 1 }, exitStatus: 2 },
      leftOut: [{ nextStart: 50 }],
    });
    expect(last.document).toMatchObject({
      result: { lints: [{ name: 'last', place: null, group: 'code', untrusted: { message: warning.message } }] },
      leftOut: [],
    });
  });

  it('distinguishes a clean project from code warnings alone', async () =>
  {
    expect((await readLints([])).document).toMatchObject({ result: { exitStatus: 0, lints: [] } });
    expect((await readLints([warning])).document).toMatchObject({ result: { exitStatus: 3 } });
  });

  it('returns a call error when the compiler cannot read the project', async () =>
  {
    const proofSystem = createSpecProofSystem({
      lintProject: () => Promise.resolve(buildSpecSourcesRejected({ crateName: 'app', message: 'unknown value' })),
    });
    const { machine } = await createSpecInstalledCheckout(proofSystem);

    expect(await runSpecTool({ machine: machine, tool: lintTool })).toMatchObject({
      isError: true,
      document: { error: { code: 'build-failed' } },
    });
  });

  it.each([{ group: 'warnings' }, { sarif: 'file' }, { overwrite: true }, { 'allow-code-warnings': true }])(
    'refuses a call with %j',
    (input) =>
    {
      expect(lintTool.inputSchema.safeParse(input).success).toBe(false);
    },
  );
});
