import type { Result } from '@rattlebell/contract/errors';

import type { ListedTest, TestAnswerTarget } from '../proof-system.ts';
import type { ToolRunEndFinished } from './diagnostic-lines.ts';
import type { ToolTestTarget } from './test-report.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

import { buildUnreadableCause } from './diagnostic-lines.ts';

// Unlike the JSON report of a run, --list prints one unnamed group per target, even where no name matches, and one group
// for the examples of every library together. The compiler visits libraries by crate name first, then programs by crate
// name, then test files by file name.
const groupOrder = { lib: 0, bin: 1, test: 2 };

const compareTargets = (left: ToolTestTarget, right: ToolTestTarget): number =>
{
  return groupOrder[left.kind] - groupOrder[right.kind] || compareCodeUnits(left.name, right.name);
};

const NAME_END = ': test';

// null leaves a failed build to the reader of source errors.
export const readTestList = (params: {
  end: ToolRunEndFinished;
  targets: ToolTestTarget[] | 'documentation';
  outputLines: string[];
}): Result<ListedTest[] | null, string> =>
{
  if (params.end.kind !== 'exited' || params.end.exitCode !== 0)
  {
    return { success: true, value: null };
  }

  const targets: TestAnswerTarget[] = params.targets === 'documentation'
    ? [{ kind: 'documentation' }]
    : params.targets.toSorted(compareTargets).map((entry) => entry.target);
  const tests: ListedTest[] = [];
  let group = 0;
  let count = 0;

  for (const line of params.outputLines)
  {
    if (line === '')
    {
      continue;
    }

    const target = targets[group];

    if (target === undefined)
    {
      return { success: false, error: buildUnreadableCause('it lists more targets than the project has to test') };
    }

    if (line.endsWith(NAME_END) && line.length > NAME_END.length)
    {
      tests.push({ target: target, name: line.slice(0, -NAME_END.length) });
      count += 1;
      continue;
    }

    if (line !== `${count} ${count === 1 ? 'test' : 'tests'}, 0 benchmarks`)
    {
      return {
        success: false,
        error: buildUnreadableCause('the list of tests does not match the count of its target'),
      };
    }

    group += 1;
    count = 0;
  }

  if (group !== targets.length)
  {
    return { success: false, error: buildUnreadableCause(`it lists ${group} of the ${targets.length} test targets`) };
  }

  return { success: true, value: tests };
};
