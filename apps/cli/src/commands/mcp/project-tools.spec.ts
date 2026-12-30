import type { SpecFunctionFields } from '@rattlebell/contract/contracts-document.fixtures';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import {
  buildSpecClause,
  buildSpecContracts,
  buildSpecFunction,
  buildSpecStruct,
} from '@rattlebell/contract/contracts-document.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecCheckout } from '../../testing/locked-project.ts';
import type { SpecProofSystem } from '../../testing/proof-system.ts';

import { serveSpecContracts } from '../../testing/contracts.ts';
import {
  createSpecInstalledCheckout,
  createSpecMachine,
  createSpecProjectFolder,
  specLockedAppManifest,
} from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { serveSpecPackage } from '../../testing/served-answers.ts';
import { runSpecTool } from '../../testing/tool-answers.ts';
import { getContractCoverageTool, getContractsTool, getProjectTool } from './project-tools.ts';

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

describe('get_contract_coverage', () =>
{
  const tool = getContractCoverageTool;
  const geometry = { name: 'geometry', version: '1.0.0' };
  const inherited = buildSpecClause('ensures', 'result > 0', { place: null });
  const covered = buildSpecFunction('geometry::covered', { clauses: [inherited] });
  const incomplete = buildSpecFunction('geometry::partial', { isComplete: false, clauses: [inherited] });
  const missing = buildSpecFunction('geometry::bare', { docComment: 'A comment alone.', isTotal: true });

  it('counts the project without returning signatures, comments or clauses', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const answer = await runSpecTool({ machine: machine, tool: tool });

    expect(answer).toMatchObject({
      isError: false,
      document: {
        result: {
          name: 'app',
          origin: 'project-build',
          path: null,
          coverage: { total: 1, withClauses: 0, withoutClauses: 1, incomplete: 0 },
          gaps: [{ reason: 'no-clauses', place: { path: 'src/lib.rt' } }],
          exitStatus: 2,
        },
        leftOut: [],
      },
    });
    expect(answer.document).not.toHaveProperty('result.declarations');
    expect(answer.document).not.toHaveProperty('result.gaps.0.untrusted');
    expect(machine.proofSystem.proofRuns).toEqual([]);
  });

  it('keeps the whole selection and verdict beside a later page of gaps of the locked version', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const document = buildSpecContracts({ ...geometry, functions: [missing, covered, incomplete] });

    serveSpecPackage('geometry', { version: '1.1.0' });
    serveSpecContracts(geometry, document);

    const answer = await runSpecTool({ machine: machine, tool: tool, input: { package: 'geometry', start: 1 } });

    expect(answer.document).toMatchObject({
      result: {
        name: 'geometry',
        origin: 'registry',
        version: '1.0.0',
        compiler: document.compiler,
        coverage: { total: 3, withClauses: 1, withoutClauses: 1, incomplete: 1 },
        exitStatus: 2,
        gaps: [{
          path: incomplete.path,
          compilerPath: incomplete.compilerPath,
          place: incomplete.place,
          reason: 'incomplete',
        }],
      },
      leftOut: [],
    });
    expect(machine.proofSystem.contractsRuns).toEqual([]);
  });

  it.each([
    { path: 'covered', status: 0, total: 1, withClauses: 1, incomplete: 0 },
    { path: 'partial', status: 3, total: 1, withClauses: 0, incomplete: 1 },
    { path: 'Shape', status: 3, total: 0, withClauses: 0, incomplete: 0 },
  ])('counts only the public functions below $path', async (test) =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecContracts(
      geometry,
      buildSpecContracts({
        ...geometry,
        functions: [missing, covered, incomplete],
        types: [buildSpecStruct({ path: 'geometry::Shape' })],
      }),
    );

    const answer = await runSpecTool({
      machine: machine,
      tool: tool,
      input: { package: 'geometry', path: test.path },
    });

    expect(answer.document).toMatchObject({
      result: {
        path: test.path,
        exitStatus: test.status,
        coverage: { total: test.total, withClauses: test.withClauses, withoutClauses: 0, incomplete: test.incomplete },
      },
    });
  });

  it('refuses other packages before any request and keeps a missing path distinct from an empty selection', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();
    const outside = await runSpecTool({ machine: machine, tool: tool, input: { package: 'circles' } });

    expect(outside).toMatchObject({ isError: true, document: { error: { code: 'not-in-graph' } } });
    expect(machine.proofSystem.contractsRuns).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);

    const absent = await runSpecTool({ machine: machine, tool: tool, input: { path: 'absent' } });

    expect(absent).toMatchObject({ isError: true, document: { error: { code: 'function-not-found' } } });
  });
});
