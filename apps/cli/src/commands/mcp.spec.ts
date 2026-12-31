import type { CallToolResult } from '@modelcontextprotocol/client';

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildSpecFoundFunction } from '@rattlebell/contract/function-search.fixtures';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import type { CommandContext, ProtocolHost } from '../command.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';

import { getSpecError } from '../testing/bell-result.ts';
import { buildRecordingSpecContext, listSpecNoticeTexts } from '../testing/command-context.ts';
import { createSpecInstalledCheckout, serveSpecTestingPackage } from '../testing/locked-project.ts';
import { connectSpecMcpClient } from '../testing/mcp-client.ts';
import { createSpecProofSystem } from '../testing/proof-system.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadSpecMeasuringFunction } from '../testing/tool-answers.ts';
import { mcpCommand } from './mcp.ts';
import { serverInstructions, tools } from './mcp/tools.ts';

const INPUT = { options: { folder: null }, positionals: [] };

// A client that ends its session at once.
const leavingHost: ProtocolHost = {
  openConnection: () =>
  {
    return { input: new PassThrough().end(), output: new PassThrough(), stopSignal: new AbortController().signal };
  },
  openCallContext: () =>
  {
    throw new Error('The client called no tool.');
  },
};

const buildSpecProgramTerminal = (isInteractive: boolean): CommandContext['programTerminal'] =>
{
  return {
    isInteractive: isInteractive,
    isInterruptShared: isInteractive,
    release: () => undefined,
    writeLine: () => undefined,
  };
};

const listNoticesOfRun = async (isInteractive: boolean): Promise<string[]> =>
{
  const { context, reportedEvents } = buildRecordingSpecContext({ cwd: await createTemporaryFolder(), answers: [] });

  const outcome = await mcpCommand.run(INPUT, {
    ...context,
    programTerminal: buildSpecProgramTerminal(isInteractive),
    protocolHost: leavingHost,
  });

  expect(outcome).toEqual({ success: true, value: null });

  return listSpecNoticeTexts(reportedEvents);
};

// One that answers every question a tool asks, with one function and without an open goal.
const createAnsweringProofSystem = (): SpecProofSystem =>
{
  return createSpecProofSystem({
    loadContracts: () => Promise.resolve({ success: true, value: { kind: 'loaded', functions: [], types: [] } }),
    loadCrateFunctions: loadSpecMeasuringFunction,
    loadFunctions: () => Promise.resolve({ success: true, value: { kind: 'loaded', functions: [] } }),
    lintProject: () => Promise.resolve({ success: true, value: { kind: 'linted', lints: [] } }),
    measureStrength: () => Promise.resolve({ success: true, value: { kind: 'measured', functions: [] } }),
    buildProject: () =>
      Promise.resolve({ success: true, value: { kind: 'built', programs: [], functionCounts: null } }),
    proveProject: () => Promise.resolve({ success: true, value: { crates: [] } }),
    proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: [] } }),
  });
};

type SpecSession = {
  instructions: string | undefined;
  callTool: (name: string, input: Record<string, unknown>) => Promise<CallToolResult>;
};

// The server with its own tools, in an installed app that depends on geometry.
const openSpecSession = async (): Promise<SpecSession> =>
{
  const { machine } = await createSpecInstalledCheckout(createAnsweringProofSystem(), 'testing');
  const input = new PassThrough();
  const output = new PassThrough();
  const ended = mcpCommand.run(INPUT, {
    ...machine.buildContext({ isOffline: false }),
    protocolHost: {
      openConnection: () => ({ input: input, output: output, stopSignal: new AbortController().signal }),
      openCallContext: () => machine.buildContext({ isOffline: false }),
    },
  });
  const { client } = await connectSpecMcpClient({ input: input, output: output });

  onTestFinished(async () =>
  {
    input.end();
    await ended;
  });

  return {
    instructions: client.getInstructions(),
    callTool: (name, toolInput) => client.callTool({ name: name, arguments: toolInput }),
  };
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('mcpCommand', () =>
{
  it('refuses a run whose stdout holds its outcome, as with --json', async () =>
  {
    const { context } = buildRecordingSpecContext({ cwd: '/project', answers: [] });

    expect(getSpecError(await mcpCommand.run(INPUT, context)).code).toBe('invalid-request');
  });

  it('refuses a file as its folder before it serves', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const { context } = buildRecordingSpecContext({ cwd: folderPath, answers: [] });

    await writeFile(join(folderPath, 'rattlebell.json'), '{}\n');

    const outcome = await mcpCommand.run({ options: { folder: 'rattlebell.json' }, positionals: [] }, {
      ...context,
      protocolHost: leavingHost,
    });

    expect(getSpecError(outcome)).toMatchObject({
      code: 'invalid-request',
      fix: expect.stringContaining('--folder') as unknown,
    });
  });

  it('tells a person at a terminal that it waits for a client, and a client nothing', async () =>
  {
    expect(await listNoticesOfRun(true)).toEqual([
      expect.stringContaining('waits for an MCP client on stdin'),
    ]);
    expect((await listNoticesOfRun(true))[0]).toContain('https://rattlebell.com/docs/mcp');
    expect(await listNoticesOfRun(false)).toEqual([]);
  });

  it('answers a call of each tool, and sends the registry nothing but reads', async () =>
  {
    const inputs: Record<string, Record<string, unknown>> = {
      get_project: {},
      get_contracts: {},
      get_contract_coverage: {},
      prove: { function: 'measure' },
      check: { timeoutSeconds: 60 },
      check_sources: { program: 'app' },
      lint: { group: 'contract' },
      measure_strength: { timeoutSeconds: 30 },
      list_mutations: { kinds: ['comparison'] },
      search_functions: { query: 'sorted', takes: '&mut Vec<_>' },
      why_package: { package: 'geometry' },
      get_capabilities: { package: 'geometry' },
      audit: { package: 'geometry' },
      add_package: { package: 'circles', range: '^1.0.0' },
    };
    const session = await openSpecSession();

    serveSpecTestingPackage('circles');
    fakeRegistry.answerRoute('GET /api/v1/function-search', [
      buildJsonAnswer(200, { functions: [buildSpecFoundFunction()], isPartial: false, nextCursor: null }),
    ]);

    expect(Object.keys(inputs)).toEqual(tools.map((tool) => tool.name));
    expect(session.instructions).toBe(serverInstructions);

    for (const [name, input] of Object.entries(inputs))
    {
      const answer = await session.callTool(name, input);

      expect(answer, name).toMatchObject({ isError: false, structuredContent: { result: {}, leftOut: [] } });
    }

    expect(fakeRegistry.requests.some((request) => request.path.includes('circles'))).toBe(true);
    expect(fakeRegistry.requests.filter((request) => request.method !== 'GET')).toEqual([]);
  }, 30_000);

  it('answers the error of bell with its code and its fix', async () =>
  {
    const session = await openSpecSession();

    expect(await session.callTool('why_package', { package: 'circles' })).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: 'not-in-graph', fix: expect.stringContaining('Check the spelling of circles') as unknown },
        untrusted: { message: expect.stringContaining('holds no package circles') as unknown },
      },
    });
  });

  it('stands in the docs with each of its tools', async () =>
  {
    const page = await readFile(join(import.meta.dirname, '../../../../docs/mcp.md'), 'utf8');
    const rowNames = [...page.matchAll(/^\| `([a-z_]+)`/gmu)].map((match) => match[1]);

    expect(rowNames).toEqual(tools.map((tool) => tool.name));
  });
});
