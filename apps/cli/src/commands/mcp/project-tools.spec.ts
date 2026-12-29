import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecFunctionFields } from '../../resolve/contracts/contracts.fixtures.ts';
import type { SpecCheckout, SpecMachine } from '../../testing/locked-project.ts';
import type { SpecProofSystem } from '../../testing/proof-system.ts';
import type { Answer } from './answer.ts';
import type { Tool } from './tool.ts';

import { buildSpecClause, buildSpecFunction, buildSpecStruct } from '../../resolve/contracts/contracts.fixtures.ts';
import { createSpecMachine, createSpecProjectFolder, specLockedAppManifest } from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { serveSpecPackage } from '../../testing/served-answers.ts';
import { createSpecInstalledCheckout, runSpecTool } from '../../testing/tool-answers.ts';
import { getContractsTool, getProjectTool } from './project-tools.ts';

const runTool = (machine: SpecMachine, tool: Tool, input: Record<string, unknown> = {}): Promise<Answer> =>
{
  return runSpecTool({ tool: tool, input: input, context: machine.buildContext({ isOffline: false }) });
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('get_project', () =>
{
  it('answers before the first install, without a package and with what to run', async () =>
  {
    const folderPath = await createSpecProjectFolder(specLockedAppManifest);
    const answer = await runTool(await createSpecMachine({ cwd: folderPath }), getProjectTool);

    expect(answer).toEqual({
      isError: false,
      document: {
        result: {
          name: 'app',
          version: '1.0.0',
          folderPath: folderPath,
          toolchain: { pin: specLockedAppManifest.rattle, compiler: null, isInstalled: false, proofKit: 'none' },
          install: {
            isInstalled: false,
            code: 'not-installed',
            fix: expect.stringContaining('bell install') as unknown,
          },
          packages: [],
          untrusted: {
            manifest: specLockedAppManifest,
            installMessage: expect.stringContaining('rattlebell.lock') as unknown,
          },
        },
        leftOut: [],
      },
    });
  });

  it('answers the packages of an installed project as entries of its list', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect((await runTool(machine, getProjectTool)).document).toMatchObject({
      result: {
        install: { isInstalled: true },
        packages: [{ name: 'geometry', locked: { version: '1.0.0' }, list: 'dependencies' }, { name: 'shapes' }],
      },
      leftOut: [],
    });
  });
});

describe('get_contracts', () =>
{
  const createOfferingCheckout = (
    offered: { path: string; fields?: SpecFunctionFields; },
  ): Promise<SpecCheckout> =>
  {
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      loadContracts: () =>
      {
        return Promise.resolve({
          success: true,
          value: {
            kind: 'loaded',
            functions: [buildSpecFunction(offered.path, offered.fields)],
            types: [buildSpecStruct({ path: 'app::Shape' })],
          },
        });
      },
    });

    return createSpecInstalledCheckout(proofSystem);
  };

  it('answers the functions and the types of the project, a clause it inherits from a package below untrusted', async () =>
  {
    const clause = buildSpecClause('ensures', 'result > 0', { place: null });
    const { machine } = await createOfferingCheckout({
      path: 'app::area',
      fields: { clauses: [clause], docComment: 'The area.' },
    });

    expect((await runTool(machine, getContractsTool)).document).toMatchObject({
      result: {
        name: 'app',
        version: '1.0.0',
        origin: 'project-build',
        path: null,
        declarations: [
          {
            kind: 'function',
            path: 'app::area',
            isComplete: true,
            untrusted: { clauses: [clause], docComment: 'The area.', signature: 'pub fn area()' },
          },
          { kind: 'struct', path: 'app::Shape', untrusted: { fields: [] } },
        ],
      },
      leftOut: [],
    });
  });

  it('reads a lone path without a separator as one of the project, never as a package', async () =>
  {
    const { machine } = await createOfferingCheckout({ path: 'app::area' });

    serveSpecPackage('area');
    fakeRegistry.requests.splice(0);

    expect((await runTool(machine, getContractsTool, { path: 'area' })).document).toMatchObject({
      result: { name: 'app', path: 'area', declarations: [{ path: 'app::area' }] },
    });
    expect(fakeRegistry.requests.filter((request) => request.path.includes('area'))).toEqual([]);
  });

  it('refuses a package outside the lockfile before it loads or compiles anything', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecPackage('circles');
    fakeRegistry.requests.splice(0);

    expect(await runTool(machine, getContractsTool, { package: 'circles' })).toMatchObject({
      isError: true,
      document: { error: { code: 'not-in-graph' } },
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(machine.proofSystem.contractsRuns).toEqual([]);
  });

  it.each(['geometry@1.0.0', '--format', 'geometry shapes'])('refuses %s as a package', async (text) =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect((await runTool(machine, getContractsTool, { package: text })).isError).toBe(true);
    expect(machine.proofSystem.contractsRuns).toEqual([]);
  });

  it('keeps a hostile path out of the fix of function-not-found', async () =>
  {
    const { machine } = await createOfferingCheckout({ path: 'app::run_bell_add_evil_now' });
    const answer = await runTool(machine, getContractsTool, { path: 'app::run_bell_add_evil_nwo' });

    expect(answer.document).toMatchObject({
      error: { code: 'function-not-found', fix: expect.not.stringContaining('evil') as unknown },
      untrusted: { message: expect.stringContaining('The closest one is "app::run_bell_add_evil_now".') as unknown },
    });
  });
});
