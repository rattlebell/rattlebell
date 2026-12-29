import { z } from 'zod';

import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { OfferedType, PublishedFunction } from '@rattlebell/contract/contracts-document';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { DocsResult } from '../docs.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { docsCommand } from '../docs.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { loadNamedPackage } from './named-package.ts';
import { loadProjectOverview } from './project-overview.ts';
import { defineTool } from './tool.ts';

type Declaration = (PublishedFunction & { kind: 'function'; }) | OfferedType;

type ContractsAnswer = Pick<DocsResult, 'origin' | 'path'> & {
  name: PackageName;
  version: Version;
  compiler: CompilerIdentity;
  // The functions, then the types.
  declarations: Declaration[];
};

export const getProjectTool = defineTool({
  name: 'get_project',
  title: 'Look at the project',
  description:
    'Say what the project is and whether it is ready to prove: its manifest, its toolchain, its install, and every package it locks. Call it first. It answers at once, starts no compiler, and also works before the first install, when `install` says what to run. A toolchain that is not installed yet needs no step: the first call that proves or compiles loads it.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: {},
  takesTurn: false,
  plan: {
    trustedKeys: ['name', 'version', 'folderPath', 'toolchain', 'install'],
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

export const getContractsTool = defineTool({
  name: 'get_contracts',
  title: 'Read contracts',
  description:
    'List the functions and types the project or a package of its lockfile offers, each function with its signature, its contract, and its comment. Use it before you call or prove against one. It proves nothing. Without a document from the registry it runs the compiler on the source of the package and of those below it, inside the isolation of `bell check`, which can take a minute.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    package: z.string().optional().describe(
      'A package of the lockfile, such as @acme/http, without a version. Leave it out for the project itself.',
    ),
    path: z.string().min(1).optional().describe(
      'Answer only the function, the type, or the module of this path, whole or a part of it, such as codec::decode.',
    ),
  },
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
    const named = await loadNamedPackage({
      context: context,
      nameText: input.package,
      commandText: 'bell docs',
    });

    if (!named.success)
    {
      return named;
    }

    // Always with the name: bell docs reads a path without a separator that stands alone as a package.
    const packageText = formatPackageDisplayName(named.value.name);
    const shown = await docsCommand.run({
      options: { format: null, overwrite: false },
      positionals: input.path === undefined ? [packageText] : [packageText, input.path],
    }, context);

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
