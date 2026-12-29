import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';
import { z } from 'zod';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CheckResult } from '../check.ts';
import type { FunctionAnswer, ProofEntry, ProofSummary } from './proof-entries.ts';

import { PATH_SEPARATOR } from '../../resolve/rattle-paths.ts';
import { checkCommand } from '../check.ts';
import { proveCommand } from '../prove.ts';
import { buildProofSummary, listProofEntries, selectFunctionEntries } from './proof-entries.ts';
import { defineTool } from './tool.ts';

type ProveAnswer = ProofSummary & {
  // null for a call that names no function.
  functionAnswer: FunctionAnswer | null;
  answers: ProofEntry[];
};

type CheckAnswer = ProofSummary & Pick<CheckResult, 'compiler' | 'provenance'> & {
  answers: ProofEntry[];
};

const ANSWERS_MAX_COUNT = 20;

const summaryKeys = ['isEveryPackageAccepted', 'openGoalCount', 'unlistedGoalCount'] as const satisfies (
  keyof ProofSummary
)[];

// Beside these an entry holds what the prover and the compiler print, which quotes the sources of any package, and the
// settings a manifest names.
const answerKeys: (
  | 'name'
  | 'version'
  | 'state'
  | 'cause'
  | 'place'
  | 'functionName'
  | 'functionNames'
  | 'assumed'
  | 'dependency'
  | 'timeoutSeconds'
)[] = [
  'name',
  'version',
  'state',
  'cause',
  'place',
  'functionName',
  'functionNames',
  'assumed',
  'dependency',
  'timeoutSeconds',
];

const buildFunctionPathError = (): BellError =>
{
  return {
    code: 'invalid-request',
    message: `\`function\` takes the name the goals give a function, which holds no ${PATH_SEPARATOR}, and got a path.`,
    fix:
      'Name the function without its crate and its modules, a method behind its type: `Point-scale` for `geometry::Point::scale`. The goals of a call without `function` carry the names.',
  };
};

export const proveTool = defineTool({
  name: 'prove',
  title: 'Prove the project',
  description:
    'Try every goal of the project and its packages, and list the open ones with what is known at each: its facts, the values that break it, and proof text to paste. Use it while you work on a proof, again after each edit. It takes minutes, runs the compiler on the source of every package inside the isolation of `bell check`, and gives no verdict: `check` does.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    function: z.string().min(1).optional().describe(
      'Answer the goals of this function alone, by the name an earlier call gives it as `functionName`, such as `Point-scale`, never by a path with ::. It still proves the whole project.',
    ),
  },
  takesTurn: true,
  plan: {
    trustedKeys: [...summaryKeys, 'functionAnswer'],
    list: {
      key: 'answers',
      trustedKeys: answerKeys,
      maxCount: ANSWERS_MAX_COUNT,
      hint: 'Each call proves again, so name one `function` to read its goals alone.',
    },
    wholeHint: 'Run `bell prove --json` in the project for the whole of it.',
  },
  run: async (input, context): Promise<BellResult<ProveAnswer>> =>
  {
    if (input.function?.includes(PATH_SEPARATOR) === true)
    {
      return { success: false, error: buildFunctionPathError() };
    }

    const proved = await proveCommand.run({ options: { 'default-tactic': false }, positionals: [] }, context);

    if (!proved.success)
    {
      return proved;
    }

    const { packages } = proved.value;
    const selection = input.function === undefined ? null : selectFunctionEntries(packages, input.function);
    const answer: ProveAnswer = {
      ...buildProofSummary(packages),
      functionAnswer: selection?.answer ?? null,
      answers: selection?.entries ?? listProofEntries(packages),
    };

    return { success: true, value: answer };
  },
});

export const checkTool = defineTool({
  name: 'check',
  title: 'Check the project',
  description:
    'Prove the project and its packages from an empty folder, which alone gives the verdict. Use it once `prove` shows no open goal, and before a publish. It takes minutes, longer than `prove`, says less of an open goal, and runs the compiler on the source of every package inside the isolation of `bell check`.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    timeoutSeconds: z.int().min(1).max(CHILD_PROCESS_TIMEOUT_MAX_SECONDS).optional().describe(
      'Stop the proof after this many seconds, which leaves every package undecided. Without it, the proof runs to its end.',
    ),
  },
  takesTurn: true,
  plan: {
    trustedKeys: [...summaryKeys, 'compiler', 'provenance'],
    list: {
      key: 'answers',
      trustedKeys: answerKeys,
      maxCount: ANSWERS_MAX_COUNT,
      hint: 'Each call checks again; `prove` with a `function` lists the goals of one alone.',
    },
    wholeHint: 'Run `bell check --json` in the project for the whole of it.',
  },
  run: async (input, context) =>
  {
    const checked = await checkCommand.run({
      options: { timeout: input.timeoutSeconds === undefined ? null : String(input.timeoutSeconds) },
      positionals: [],
    }, context);

    if (!checked.success)
    {
      return checked;
    }

    const { compiler, packages, provenance } = checked.value;
    const answer: CheckAnswer = {
      ...buildProofSummary(packages),
      compiler: compiler,
      provenance: provenance,
      answers: listProofEntries(packages),
    };

    return { success: true, value: answer };
  },
});
