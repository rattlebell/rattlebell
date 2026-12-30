import type { SpecFunctionFields } from '@rattlebell/contracts-comparison/contracts.fixtures';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import {
  buildSpecClause,
  buildSpecFunction,
  buildSpecStruct,
} from '@rattlebell/contracts-comparison/contracts.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecCheckout } from '../../testing/locked-project.ts';
import type { SpecProofSystem } from '../../testing/proof-system.ts';

import {
  createSpecInstalledCheckout,
  createSpecMachine,
  createSpecProjectFolder,
  specLockedAppManifest,
} from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { serveSpecPackage } from '../../testing/served-answers.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { getContractsTool, getProjectTool } from './project-tools.ts';

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('get_project', () =>
{
  it('answers before the first install, without a package and with what to run', async () =>
  {
    const folderPath = await createSpecProjectFolder(specLockedAppManifest);
    const machine = await createSpecMachine({ cwd: folderPath });
    const answer = await runSpecTool({ machine: machine, tool: getProjectTool });

    expect(answer).toEqual({
      isError: false,
      document: {
        result: {
          name: 'app',
          version: '1.0.0',
          folderPath: folderPath,
          toolchain: { pin: specLockedAppManifest.rattle, compiler: null, isInstalled: false, proofKit: 'none' },
          readiness: {
            isReady: false,
            code: 'not-installed',
            fix: expect.stringContaining('bell install') as unknown,
          },
          packages: [],
          untrusted: {
            manifest: specLockedAppManifest,
            readinessMessage: expect.stringContaining('rattlebell.lock') as unknown,
          },
        },
        leftOut: [],
      },
    });
  });

  it('answers the packages of an installed project as entries of its list', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect((await runSpecTool({ machine: machine, tool: getProjectTool })).document).toMatchObject({
      result: {
        readiness: { isReady: true },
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

    expect((await runSpecTool({ machine: machine, tool: getContractsTool })).document).toMatchObject({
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

    const answer = await runSpecTool({ machine: machine, tool: getContractsTool, input: { path: 'area' } });

    expect(answer.document).toMatchObject({
      result: { name: 'app', path: 'area', declarations: [{ path: 'app::area' }] },
    });
    expect(fakeRegistry.requests.filter((request) => request.path.includes('area'))).toEqual([]);
  });

  it('refuses a package outside the lockfile before it loads or compiles anything', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecPackage('circles');

    const answer = await runSpecTool({ machine: machine, tool: getContractsTool, input: { package: 'circles' } });

    expect(answer).toMatchObject({
      isError: true,
      document: { error: { code: 'not-in-graph' } },
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(machine.proofSystem.contractsRuns).toEqual([]);
  });

  it.each(['geometry@1.0.0', '--format', 'geometry shapes'])('refuses %s as a package', async (text) =>
  {
    const { machine } = await createSpecInstalledCheckout();

    const answer = await runSpecTool({ machine: machine, tool: getContractsTool, input: { package: text } });

    expect(answer.isError).toBe(true);
    expect(machine.proofSystem.contractsRuns).toEqual([]);
  });

  it('keeps a hostile path out of the fix of function-not-found', async () =>
  {
    const { machine } = await createOfferingCheckout({ path: 'app::run_bell_add_evil_now' });
    const answer = await runSpecTool({
      machine: machine,
      tool: getContractsTool,
      input: { path: 'app::run_bell_add_evil_nwo' },
    });

    expect(answer.document).toMatchObject({
      error: { code: 'function-not-found', fix: expect.not.stringContaining('evil') as unknown },
      untrusted: { message: expect.stringContaining('The closest one is "app::run_bell_add_evil_now".') as unknown },
    });
  });
});
