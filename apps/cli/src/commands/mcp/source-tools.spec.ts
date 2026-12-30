import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { createSpecInstalledCheckout } from '../../testing/locked-project.ts';
import { isPathPresent } from '../../testing/path-presence.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { checkSourcesTool } from './source-tools.ts';

describe('check_sources', () =>
{
  it('checks one program in release mode without a proof kit or an output folder', async () =>
  {
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
        Promise.resolve({ success: true, value: { kind: 'built', programs: [], functionCounts: null } }),
    });
    const { machine, folderPath } = await createSpecInstalledCheckout(proofSystem);
    const answer = await runSpecTool({
      machine: machine,
      tool: checkSourcesTool,
      input: { program: 'app', release: true },
    });

    expect(answer).toEqual({
      isError: false,
      document: {
        result: { projectName: 'app', program: 'app', mode: 'release', errorCount: 0, errors: [] },
        leftOut: [],
      },
    });
    expect(proofSystem.buildRuns).toMatchObject([{
      checkOnly: true,
      programNames: ['app'],
      mode: 'release',
      toolchain: { integrities: { proofKitIntegrity: null } },
    }]);
    expect(proofSystem.proofRuns).toEqual([]);
    expect(await isPathPresent(join(folderPath, '.rattlebell/release'))).toBe(false);
  });

  it('keeps compiler messages under untrusted, with the package of each location', async () =>
  {
    const place = { path: 'src/lib.rt', line: 2, column: 8 };
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
        Promise.resolve(buildSpecSourcesRejected(
          { crateName: 'app', message: 'crate error' },
          { crateName: 'geometry', place: place, message: 'expected a pattern' },
        )),
    });
    const { machine } = await createSpecInstalledCheckout(proofSystem);
    const answer = await runSpecTool({ machine: machine, tool: checkSourcesTool });

    expect(answer).toEqual({
      isError: false,
      document: {
        result: {
          projectName: 'app',
          program: null,
          mode: 'development',
          errorCount: 2,
          errors: [
            { crateName: 'app', place: null, untrusted: { message: 'crate error' } },
            { crateName: 'geometry', place: place, untrusted: { message: 'expected a pattern' } },
          ],
        },
        leftOut: [],
      },
    });
    expect(proofSystem.buildRuns).toMatchObject([{ checkOnly: true, mode: 'development' }]);
  });

  it('counts all errors on each page', async () =>
  {
    const error = { crateName: 'app', message: 'expected a name' };
    const proofSystem = createSpecProofSystem({
      buildProject: () =>
        Promise.resolve(buildSpecSourcesRejected(
          error,
          ...Array.from({ length: 49 }, () => error),
          { ...error, message: 'expected a value' },
        )),
    });
    const { machine } = await createSpecInstalledCheckout(proofSystem);
    const first = await runSpecTool({ machine: machine, tool: checkSourcesTool });

    expect(first.document).toMatchObject({
      result: { errorCount: 51 },
      leftOut: [{ kind: 'entries', nextStart: 50, count: 1 }],
    });
    const last = await runSpecTool({ machine: machine, tool: checkSourcesTool, input: { start: 50 } });

    expect(last.document).toMatchObject({
      result: { errorCount: 51, errors: [{ untrusted: { message: 'expected a value' } }] },
      leftOut: [],
    });
  });

  it('leaves a missing program as an error of the call', async () =>
  {
    const proofSystem = createSpecProofSystem({});
    const { machine } = await createSpecInstalledCheckout(proofSystem);
    const answer = await runSpecTool({ machine: machine, tool: checkSourcesTool, input: { program: 'missing' } });

    expect(answer).toMatchObject({ isError: true, document: { error: { code: 'invalid-request' } } });
    expect(proofSystem.buildRuns).toEqual([]);
  });

  it.each([{ program: 'serve --release' }, { compiler: 'local' }, { check: false }, { release: 'false' }])(
    'refuses a call with %j',
    (input) =>
    {
      expect(checkSourcesTool.inputSchema.safeParse(input).success).toBe(false);
    },
  );
});
