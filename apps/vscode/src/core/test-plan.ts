import type { ListedTest, TestAnswerTarget, TestTarget } from '@rattlebell/contract/test-command';

// A leaf represents what a single name can run. --lib --exact selects that name across all the libraries.
export type TestCase = {
  id: string;
  name: string;
  tests: ListedTest[];
};

export type TestGroup = {
  id: string;
  label: string;
  target: TestTarget;
  cases: TestCase[];
};

const choiceOf = (target: TestAnswerTarget): TestTarget =>
{
  return target.kind === 'internal-crate' ? { kind: 'library' } : target;
};

const labelOf = (target: TestTarget): string =>
{
  switch (target.kind)
  {
    case 'library':
      return 'Library and internal crates';
    case 'program':
      return `Program ${target.name}`;
    case 'test-file':
      return `Test file ${target.name}`;
    case 'documentation':
      return 'Documentation';
  }
};

const groupIdOf = (test: ListedTest): string =>
{
  const target = choiceOf(test.target);

  return 'name' in target ? `${target.kind}:${target.name}` : target.kind;
};

const caseId = (groupId: string, name: string): string => JSON.stringify([groupId, name]);

export const testCaseIdOf = (test: ListedTest): string => caseId(groupIdOf(test), test.name);

export const groupProjectTests = (tests: ListedTest[]): TestGroup[] =>
{
  const groups: TestGroup[] = [];

  for (const [id, entries] of Map.groupBy(tests, groupIdOf))
  {
    const first = entries[0];

    if (first === undefined)
    {
      continue;
    }

    const target = choiceOf(first.target);
    const cases = [...Map.groupBy(entries, (entry) => entry.name)].map(([name, matches]) =>
    {
      return { id: caseId(id, name), name: name, tests: matches };
    });

    groups.push({ id: id, target: target, label: labelOf(target), cases: cases });
  }

  return groups;
};

export type TestProfile = 'default' | 'include-ignored' | 'release';

export type TestCall = {
  args: string[];
  cases: TestCase[];
};

const targetArguments = (target: TestTarget): string[] =>
{
  switch (target.kind)
  {
    case 'library':
      return ['--lib'];
    case 'program':
      return ['--bin', target.name];
    case 'test-file':
      return ['--test', target.name];
    case 'documentation':
      return ['--doc'];
  }
};

// Only widen a call to a whole project or target when the user chose that very item and excluded nothing below it.
// Choosing one test in a group of one still asks for its name, in case the sources have changed since discovery.
export const planTestCalls = (params: {
  projectId: string;
  groups: TestGroup[];
  include: Set<string> | undefined;
  exclude: Set<string>;
  profile?: TestProfile;
}): TestCall[] =>
{
  const { projectId, groups, include, exclude, profile = 'default' } = params;

  if (exclude.has(projectId))
  {
    return [];
  }

  const wholeProject = include === undefined || include.has(projectId);
  const options = profile === 'default' ? [] : [`--${profile}`];

  if (wholeProject && exclude.size === 0)
  {
    const cases = groups.flatMap((group) => group.cases);

    return cases.length === 0 ? [] : [{ args: options, cases: cases }];
  }

  const calls: TestCall[] = [];

  for (const group of groups)
  {
    if (exclude.has(group.id))
    {
      continue;
    }

    const args = targetArguments(group.target);

    // --doc has no option to run an ignored example.
    if (group.target.kind !== 'documentation' || profile !== 'include-ignored')
    {
      args.push(...options);
    }

    const wholeGroup = wholeProject || include?.has(group.id);

    if (wholeGroup && !group.cases.some((entry) => exclude.has(entry.id)))
    {
      calls.push({ args: args, cases: group.cases });
      continue;
    }

    for (const entry of group.cases)
    {
      if (exclude.has(entry.id) || (!wholeGroup && !include?.has(entry.id)))
      {
        continue;
      }

      // The documentation runner has only a substring filter. A full name can be the end of another crate's path.
      const isExample = group.target.kind === 'documentation';

      if (isExample && group.cases.some((other) => other !== entry && other.name.includes(entry.name)))
      {
        throw new Error(`The name "${entry.name}" also matches another example. Run the Documentation group together.`);
      }

      calls.push({ args: [...args, ...isExample ? [] : ['--exact'], '--', entry.name], cases: [entry] });
    }
  }

  return calls;
};
