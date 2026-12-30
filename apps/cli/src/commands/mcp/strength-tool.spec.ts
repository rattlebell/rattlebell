import type { FunctionStrength } from '@rattlebell/contract/strength-command';
import type { StrengthOutcome } from '@rattlebell/proof-system/proof-system';

import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSpecInstalledCheckout } from '../../testing/locked-project.ts';
import { isPathPresent } from '../../testing/path-presence.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { measureStrengthTool } from './strength-tool.ts';

const place = { path: 'src/lib.rt', line: 3, column: 1 };
const fixed: FunctionStrength = { name: 'twice', place: place, verdict: 'fixed', total: true, markedLoose: null };
const witness = { inputs: 'v = 0', first: 'result = 1', second: 'result = 0' };
const loose: FunctionStrength = { ...fixed, name: 'Byte::positive', verdict: 'loose', witness: witness };
const intentional: FunctionStrength = { ...loose, name: 'choice', markedLoose: 'either representation' };
const open: FunctionStrength = { ...fixed, name: 'nothing', verdict: 'open', reason: 'no result' };

const ask = async (outcome: StrengthOutcome, input: Record<string, unknown> = {}) =>
{
  const proofSystem = createSpecProofSystem({
    measureStrength: () => Promise.resolve({ success: true, value: outcome }),
  });
  const { machine, folderPath } = await createSpecInstalledCheckout(proofSystem, 'testing');
  const answer = await runSpecTool({ machine: machine, tool: measureStrengthTool, input: input });

  expect(proofSystem.proofRuns).toEqual([]);
  expect(await isPathPresent(join(folderPath, 'proofs'))).toBe(false);

  return { ...answer, runs: proofSystem.strengthRuns };
};

describe('measure_strength', () =>
{
  it('passes the name and timeout to the compiler, with both outcomes under untrusted', async () =>
  {
    const answer = await ask({ kind: 'measured', functions: [loose] }, {
      function: 'Byte::positive',
      timeoutSeconds: 71,
    });

    expect(answer.runs).toMatchObject([{ names: ['Byte::positive'], timeoutSeconds: 71 }]);
    expect(answer.isError).toBe(false);
    expect(answer.document).toEqual({
      result: {
        projectName: 'app',
        exitStatus: 2,
        counts: { fixed: 0, loose: 1, open: 0 },
        functions: [{
          name: 'Byte::positive',
          place: place,
          verdict: 'loose',
          total: true,
          isMarkedLoose: false,
          untrusted: { witness: witness, markedLoose: null },
        }],
      },
      leftOut: [],
    });
  });

  it('keeps the reason for an intentional choice separate from an open question', async () =>
  {
    const answer = await ask({ kind: 'measured', functions: [intentional, open] });

    expect(answer.runs).toMatchObject([{ names: [], timeoutSeconds: null }]);
    expect(answer.document).toMatchObject({
      result: {
        exitStatus: 3,
        counts: { fixed: 0, loose: 1, open: 1 },
        functions: [
          { isMarkedLoose: true, untrusted: { markedLoose: 'either representation', witness: witness } },
          { verdict: 'open', untrusted: { reason: 'no result' } },
        ],
      },
    });
  });

  it('counts later pages when reporting the status', async () =>
  {
    const outcome: StrengthOutcome = {
      kind: 'measured',
      functions: [...Array.from({ length: 50 }, (_, index) => ({ ...fixed, name: `f${index}` })), loose],
    };
    const first = await ask(outcome);
    const last = await ask(outcome, { start: 50 });

    expect(first.document).toMatchObject({
      result: { exitStatus: 2, counts: { fixed: 50, loose: 1, open: 0 } },
      leftOut: [{ nextStart: 50, count: 1 }],
    });
    expect(last.document).toMatchObject({ result: { functions: [{ verdict: 'loose' }] }, leftOut: [] });
  });

  it('reports an empty result as incomplete, and a missing name as an error', async () =>
  {
    const outcome: StrengthOutcome = { kind: 'measured', functions: [] };

    expect((await ask(outcome)).document).toMatchObject({ result: { functions: [], exitStatus: 3 } });
    expect(await ask(outcome, { function: 'absent' })).toMatchObject({
      isError: true,
      document: { error: { code: 'function-not-found' } },
    });
  });

  it('distinguishes a timeout from an open question', async () =>
  {
    expect(await ask({ kind: 'timed-out', timeoutSeconds: 30 }, { timeoutSeconds: 30 })).toMatchObject({
      isError: true,
      document: { error: { code: 'build-failed' } },
    });
  });

  it.each([
    { function: ' ' },
    { timeoutSeconds: 0 },
    { timeoutSeconds: 1.5 },
    { failOnLoose: false },
    { defaultTactic: true },
    { 'default-tactic': true },
    { sarif: 'results.sarif' },
    { overwrite: true },
  ])(
    'refuses a call with %j',
    (input) =>
    {
      expect(measureStrengthTool.inputSchema.safeParse(input).success).toBe(false);
    },
  );
});
