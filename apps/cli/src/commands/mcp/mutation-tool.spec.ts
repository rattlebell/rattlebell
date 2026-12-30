import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSpecInstalledCheckout } from '../../testing/locked-project.ts';
import { createSpecMutationProver, SPEC_MUTATED_PATH, SPEC_MUTATED_SOURCE } from '../../testing/mutated-project.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { listMutationsTool } from './mutation-tool.ts';

const ask = async (input: Record<string, unknown> = {}, source = SPEC_MUTATED_SOURCE) =>
{
  const proofSystem = createSpecMutationProver();
  const { machine, folderPath } = await createSpecInstalledCheckout(proofSystem);
  const path = join(folderPath, SPEC_MUTATED_PATH);

  await writeFile(path, source);

  const answer = await runSpecTool({ machine: machine, tool: listMutationsTool, input: input });

  expect(await readFile(path, 'utf8')).toBe(source);
  expect(proofSystem.proofRuns).toEqual([]);
  expect(proofSystem.buildRuns).toEqual([]);
  expect(proofSystem.functionsRuns).toMatchObject([{ toolchain: { integrities: { proofKitIntegrity: null } } }]);

  return answer;
};

describe('list_mutations', () =>
{
  it('previews one function without trying a change and puts the edit under untrusted', async () =>
  {
    const answer = await ask({ selector: 'add' });

    expect(answer.isError).toBe(false);
    expect(answer.document).toEqual({
      result: {
        projectName: 'app',
        availableCount: 1,
        unmutatedFunctionCount: 0,
        mutants: [{
          functionPath: 'app::add',
          place: { path: SPEC_MUTATED_PATH, line: 1, column: 35 },
          kind: 'arithmetic',
          untrusted: { original: '+', replacement: '-' },
        }],
      },
      leftOut: [],
    });
  });

  it('keeps totals on a later page of a file and leaves out project paths', async () =>
  {
    const answer = await ask({ selector: SPEC_MUTATED_PATH, start: 1 });

    expect(answer.document).toMatchObject({
      result: {
        availableCount: 2,
        unmutatedFunctionCount: 1,
        mutants: [{ functionPath: 'app::scale', untrusted: { original: '*', replacement: '/' } }],
      },
      leftOut: [],
    });
    expect(answer.document).not.toHaveProperty('result.projectFolder');
  });

  it('uses the selected kinds once each, in the order of the call', async () =>
  {
    const source = SPEC_MUTATED_SOURCE.replace('x * y', 'x * 2');
    const answer = await ask({ kinds: ['constant', 'statement', 'constant'] }, source);

    expect(answer.document).toMatchObject({
      result: {
        kinds: ['constant', 'statement'],
        availableCount: 1,
        unmutatedFunctionCount: 1,
        mutants: [{
          functionPath: 'app::scale',
          kind: 'constant',
          untrusted: { original: '2', replacement: '3' },
        }],
      },
    });
  });

  it('distinguishes no proposals from no matching function', async () =>
  {
    expect(await ask({ selector: 'bare' })).toMatchObject({
      isError: false,
      document: { result: { availableCount: 0, unmutatedFunctionCount: 1, mutants: [] } },
    });
    expect(await ask({ selector: 'absent' })).toMatchObject({
      isError: true,
      document: { error: { code: 'function-not-found' } },
    });
  });

  it.each([
    { selector: ' ' },
    { kinds: [] },
    { kinds: ['unknown'] },
    { kinds: 'condition' },
    { list: false },
    { failOnSurvivors: true },
    { write: true },
    { overwrite: true },
    { start: -1 },
  ])('refuses a call with %j', (input) =>
  {
    expect(listMutationsTool.inputSchema.safeParse(input).success).toBe(false);
  });
});
