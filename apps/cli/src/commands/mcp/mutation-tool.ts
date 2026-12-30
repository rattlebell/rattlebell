import { MUTATION_KINDS } from '@rattlebell/contract/commands';
import { z } from 'zod';

import { mutateCommand } from '../mutate.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { defineTool } from './tool.ts';

export const listMutationsTool = defineTool({
  name: 'list_mutations',
  title: 'Preview changes to test a contract',
  description:
    'List the proposed changes of bell mutate --list. A proposal says nothing about whether it would compile or survive a proof. This reads saved sources with the compiler and may download it. It tries no change, runs no proof and needs no proof kit.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    selector: z.string().trim().min(1).optional().describe(
      'One function by path or suffix, such as codec::encode, or one .rt or .rs file relative to the call folder. Leave it out for the whole project.',
    ),
    kinds: z.array(z.enum(MUTATION_KINDS)).min(1).optional().describe(
      'Only changes of these kinds. Leave out for all kinds.',
    ),
  },
  takesTurn: true,
  plan: {
    trustedKeys: ['projectName', 'availableCount', 'unmutatedFunctionCount', 'kinds'],
    list: {
      key: 'mutants',
      trustedKeys: ['functionPath', 'kind', 'place'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Each call reads the saved project again. Choose a function or file to narrow the list.',
    },
    wholeHint:
      'Run `bell mutate --list --json` with the same selection to see complete edits and reasons for omissions.',
  },
  run: async (input, context) =>
  {
    const preview = await mutateCommand.run({
      options: {
        'sarif': null,
        'overwrite': false,
        'list': true,
        'kind': input.kinds ?? null,
        'shard': null,
        'max-mutants': null,
        'timeout': null,
        'fail-on-survivors': false,
      },
      positionals: input.selector === undefined ? [] : [input.selector],
    }, context);

    if (!preview.success)
    {
      return preview;
    }

    const list = preview.value;

    if (list.listed !== true)
    {
      throw new Error('Expected the list of changes from bell mutate --list.');
    }

    return {
      success: true,
      value: {
        projectName: list.name,
        availableCount: list.availableCount,
        unmutatedFunctionCount: list.unmutatedFunctions.length,
        ...(list.kinds === undefined ? {} : { kinds: list.kinds }),
        mutants: list.mutants,
      },
    };
  },
});
