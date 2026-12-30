import { z } from 'zod';

import type { OfferedType, PublishedFunction } from '@rattlebell/contract/contracts-document';
import type { BellResult } from '@rattlebell/contract/errors';

import { getDocsCoverageExitStatus } from '@rattlebell/contract/coverage-command';

import type { CommandContext } from '../../command.ts';
import type { DocsPageSource } from '../../resolve/docs/page.ts';

import { buildDocsCoverage } from '../../resolve/docs/page.ts';
import { loadDocsSource } from '../docs.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { loadNamedPackage } from './named-package.ts';
import { loadProjectOverview } from './project-overview.ts';
import { defineTool } from './tool.ts';

type Declaration = (PublishedFunction & { kind: 'function'; }) | OfferedType;

type ContractsAnswer =
  & Pick<DocsPageSource, 'origin' | 'path'>
  & Pick<DocsPageSource['document'], 'name' | 'version' | 'compiler'>
  & {
    // The functions, then the types.
    declarations: Declaration[];
  };

export const getProjectTool = defineTool({
  name: 'get_project',
  title: 'Look at the project',
  description:
    'Say what the project is and whether it is ready to prove: its manifest, its toolchain, its readiness, and every package it locks. Call it first. It answers at once, starts no compiler, and also works before the first install, when `readiness` says what to run. A toolchain that is not installed yet needs no step: the first call that proves or compiles loads it.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: {},
  takesTurn: false,
  plan: {
    trustedKeys: ['name', 'version', 'folderPath', 'toolchain', 'readiness'],
    list: {
      key: 'packages',
      trustedKeys: ['name', 'locked', 'list'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: '`why_package` tells of one package alone.',
    },
    wholeHint: 'Read rattlebell.json, or run `bell tree --json` in the project for the packages.',
  },
  run: (_, context) => loadProjectOverview(context),
});

const contractsInput = {
  package: z.string().optional().describe(
    'A package of the lockfile, such as @acme/http, without a version. Leave it out for the project itself.',
  ),
  path: z.string().min(1).optional().describe(
    'Answer only the function, the type, or the module of this path, whole or a part of it, such as codec::decode.',
  ),
};

const loadContracts = async (
  input: z.output<z.ZodObject<typeof contractsInput>>,
  context: CommandContext,
): Promise<BellResult<DocsPageSource>> =>
{
  const named = await loadNamedPackage({
    context: context,
    nameText: input.package ?? null,
    commandText: 'bell docs',
  });

  if (!named.success)
  {
    return named;
  }

  return loadDocsSource({
    package: { name: named.value, version: null },
    path: input.path ?? null,
  }, context);
};

export const getContractsTool = defineTool({
  name: 'get_contracts',
  title: 'Read contracts',
  description:
    'List the functions and types the project or a package of its lockfile offers, each function with its signature, its contract, and its comment. Use it before you call or prove against one. It proves nothing. Without a document from the registry it runs the compiler on the source of the package and of those below it, inside the isolation of `bell check`, which can take a minute.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: contractsInput,
  takesTurn: true,
  plan: {
    trustedKeys: ['name', 'version', 'compiler', 'origin', 'path'],
    list: {
      key: 'declarations',
      trustedKeys: [
        'kind',
        'name',
        'path',
        'compilerPath',
        'place',
        'isComplete',
        'isTotal',
        'isPanicFree',
        'isUnconfined',
        'isAssumed',
        'hasPrivateFields',
      ],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Name a `path` to read less.',
    },
    wholeHint: 'Run `bell docs --json` in the project, with the name of the package, for the whole of it.',
  },
  run: async (input, context) =>
  {
    const shown = await loadContracts(input, context);

    if (!shown.success)
    {
      return shown;
    }

    const { document, origin, path } = shown.value;
    const answer: ContractsAnswer = {
      name: document.name,
      version: document.version,
      compiler: document.compiler,
      origin: origin,
      path: path,
      declarations: [
        ...document.functions.map((offered): Declaration => ({ kind: 'function', ...offered })),
        ...document.types,
      ],
    };

    return { success: true, value: answer };
  },
});

export const getContractCoverageTool = defineTool({
  name: 'get_contract_coverage',
  title: 'Find gaps in public contracts',
  description:
    'Count public functions with clauses and list those with none or with incomplete inheritance. Totals and exitStatus cover the whole selection. A 2 means at least one function has no clauses. A 3 means inheritance is incomplete or there are no public functions. A 0 means every selected function has a clause. This says nothing about proof or strength. Without a document from the registry this can run the compiler.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: contractsInput,
  takesTurn: true,
  plan: {
    trustedKeys: ['name', 'version', 'compiler', 'origin', 'path', 'coverage', 'failOnMissing', 'exitStatus'],
    list: {
      key: 'gaps',
      trustedKeys: ['path', 'compilerPath', 'place', 'reason'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Use `path` to narrow the selection. Call `get_contracts` for a declaration.',
    },
    wholeHint: 'Run `bell docs --contract-coverage --fail-on-missing --json` in the project for the full report.',
  },
  run: async (input, context) =>
  {
    const source = await loadContracts(input, context);

    if (!source.success)
    {
      return source;
    }

    const report = buildDocsCoverage(source.value, true);

    return { success: true, value: { ...report, exitStatus: getDocsCoverageExitStatus(report) } };
  },
});
