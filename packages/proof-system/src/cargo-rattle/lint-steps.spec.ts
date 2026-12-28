import type { Result } from '@rattlebell/contract/errors';

import type { SourceLint } from '../proof-system.ts';
import type { LintedCrate, LintRun } from './lint-steps.ts';

import { describe, expect, it } from 'vitest';

import { buildLintReportReader, lintSteps, readStepLints } from './lint-steps.ts';
import { readSpecLines, specProjectWithPrograms } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const toolProject = buildToolProject(specProjectWithPrograms);

const readLints = (params: {
  subject: SourceLint['subject'];
  lines: string[];
  exitCode: number;
}): Result<SourceLint[], string> =>
{
  const run: LintRun = {
    end: { kind: 'exited', exitCode: params.exitCode },
    report: readSpecLines(buildLintReportReader(toolProject, params.subject), params.lines),
  };

  return readStepLints(params.subject, run);
};

const buildExcerptLines = (place: string): string[] =>
{
  return [` --> ${place}`, '  |', '1 | the source', '  | ^^^', ''];
};

const unusedVariableLines = [
  'warning: unused variable: `extra` [unused_variables]',
  ...buildExcerptLines('acme__top/src/lib.rt:1:1'),
];

const deniedVariableLines = [
  'error: unused variable: `count` [unused_variables]',
  ...buildExcerptLines('acme__top/src/lib.rt:2:1'),
];

const unusedVariableLint: SourceLint = {
  name: 'unused_variables',
  subject: 'code',
  level: 'warning',
  message: 'unused variable: `extra`',
  suggestion: null,
  place: { path: 'src/lib.rt', line: 1, column: 1 },
};

const contractLintLines = [
  'warning[always_true]: this clause promises nothing',
  'note: say what it gives',
  ...buildExcerptLines('acme__top/src/lib.rt:3:14'),
];

const CONTRACT_END_LINE = "error: can't read acme__top/src/lib.rt/none: Not a directory (os error 20)";

const contractClosingLines = ['1 contract warning. They change nothing that is proved.', CONTRACT_END_LINE];

describe('readStepLints', () =>
{
  it('reads each lint of the code with its level, also where the count covers the denied ones alone', () =>
  {
    const lints = readLints({
      subject: 'code',
      lines: [...unusedVariableLines, ...deniedVariableLines, 'found 1 error'],
      exitCode: 1,
    });

    expect(lints).toEqual({
      success: true,
      value: [
        unusedVariableLint,
        {
          ...unusedVariableLint,
          level: 'error',
          message: 'unused variable: `count`',
          place: { path: 'src/lib.rt', line: 2, column: 1 },
        },
      ],
    });
  });

  it('reads a lint of a contract over several lines, with its suggestion', () =>
  {
    const lints = readLints({
      subject: 'contract',
      lines: [
        'warning[blind_equality]: this clause says `left` and',
        '`right` are equal',
        'note: say it',
        '',
        'another way',
        ...buildExcerptLines('serve/src/main.rt:10:9'),
        ...contractClosingLines,
      ],
      exitCode: 1,
    });

    expect(lints).toEqual({
      success: true,
      value: [{
        name: 'blind_equality',
        subject: 'contract',
        level: 'warning',
        message: 'this clause says `left` and\n`right` are equal',
        suggestion: 'say it\n\nanother way',
        place: { path: 'bins/serve/src/main.rt', line: 10, column: 9 },
      }],
    });
  });

  it('keeps a lint whose place lies outside the package, without that place', () =>
  {
    const lints = readLints({
      subject: 'code',
      lines: [
        'warning: unused variable: `extra` [unused_variables]',
        ...buildExcerptLines('shared/src/lib.rt:1:1'),
        'found 1 warning',
      ],
      exitCode: 0,
    });

    expect(lints).toEqual({ success: true, value: [{ ...unusedVariableLint, place: null }] });
  });

  it('takes a line of a new lint for its start, also where no blank line ends the excerpt before it', () =>
  {
    const lints = readLints({
      subject: 'code',
      lines: [...unusedVariableLines.slice(0, -1), ...unusedVariableLines, 'found 2 warnings'],
      exitCode: 0,
    });

    expect(lints).toEqual({ success: true, value: [unusedVariableLint, unusedVariableLint] });
  });

  it.each<{ title: string; subject: SourceLint['subject']; lines: string[]; exitCode: number; }>([
    { title: 'rattle lint is silent', subject: 'code', lines: [], exitCode: 0 },
    {
      title: 'the step over the contracts says so',
      subject: 'contract',
      lines: ['note: --lint-contracts found nothing to warn of', CONTRACT_END_LINE],
      exitCode: 1,
    },
  ])('answers no lint where $title', (testCase) =>
  {
    expect(readLints(testCase)).toEqual({ success: true, value: [] });
  });

  it.each<{ title: string; subject: SourceLint['subject']; lines: string[]; exitCode: number; cause: string; }>([
    {
      title: 'the compiler cannot read the crate',
      subject: 'code',
      lines: ["error: can't read acme__top/src/lib.rt: No such file or directory (os error 2)"],
      exitCode: 1,
      cause: "can't read acme__top/src/lib.rt: No such file or directory (os error 2)",
    },
    {
      title: 'rattle lint fails without a word',
      subject: 'code',
      lines: [],
      exitCode: 101,
      cause: 'it says no more',
    },
    {
      title: 'the step over the contracts is silent, which it never is once it linted',
      subject: 'contract',
      lines: [],
      exitCode: 0,
      cause: 'it says no more',
    },
    {
      title: 'the count of the lints is missing',
      subject: 'code',
      lines: unusedVariableLines,
      exitCode: 0,
      cause: 'it says no more',
    },
    {
      title: 'the count names more lints than the output holds',
      subject: 'code',
      lines: [...unusedVariableLines, 'found 2 warnings'],
      exitCode: 0,
      cause: 'the output of rattle lint cannot be read: it counts 2 lints of the level warning and holds 1',
    },
    {
      title: 'a warning of an unknown form stands beside a denied lint, whose count leaves it out',
      subject: 'code',
      lines: [
        'warning: something new',
        ...buildExcerptLines('acme__top/src/lib.rt:1:1'),
        ...deniedVariableLines,
        'found 1 error',
      ],
      exitCode: 1,
      cause:
        'the output of rattle lint cannot be read: it holds "warning: something new", which is no lint of a known form',
    },
    {
      title: 'a lint names no place',
      subject: 'code',
      lines: ['warning: something without a place [new_lint]', ...deniedVariableLines, 'found 1 error'],
      exitCode: 1,
      cause:
        'the output of rattle lint cannot be read: it names no place for "warning: something without a place [new_lint]"',
    },
    {
      title: 'a line is neither of a lint nor the count',
      subject: 'contract',
      lines: [...contractLintLines, 'help: read the guide', ...contractClosingLines],
      exitCode: 1,
      cause:
        'the output of rattle theorem --lint-contracts cannot be read: it holds the line "help: read the guide", which has no known form',
    },
  ])('fails where $title', (testCase) =>
  {
    expect(readLints(testCase)).toEqual({ success: false, error: testCase.cause });
  });
});

describe('lintSteps', () =>
{
  const crate: LintedCrate = {
    name: 'acme__top',
    rootFilePath: 'acme__top/src/lib.rt',
    outputPath: '/work/temporary/linted',
    logic: {
      hashesPath: '/kit/logic.hashes',
      checkedLogicPath: '/kit/checked_logic',
      sources: [{ name: 'std', folderPath: '/kit/source/std' }],
    },
    interfaces: [{ interfacePath: '/std/core.rti', codegenInterfacePath: '/std/core.rtc' }],
  };

  it('lints the code of a crate by its root file alone', () =>
  {
    expect(lintSteps.code.buildArguments(crate)).toEqual([
      'lint',
      '--crate-name',
      'acme__top',
      '--output',
      '/work/temporary/linted',
      'acme__top/src/lib.rt',
    ]);
  });

  it('lints the contracts of a crate with the logic and its interfaces, and names no contracts that can be read', () =>
  {
    expect(lintSteps.contract.buildArguments(crate)).toEqual([
      'theorem',
      '--lint-contracts',
      '--crate-name',
      'acme__top',
      '--output',
      '/work/temporary/linted',
      '--logic-hashes',
      '/kit/logic.hashes',
      '--checked-logic',
      '/kit/checked_logic',
      '--logic',
      'std=/kit/source/std',
      '--interface',
      '/std/core.rti',
      '--codegen-interface',
      '/std/core.rtc',
      '--contracts',
      'acme__top/src/lib.rt/none',
      'acme__top/src/lib.rt',
    ]);
  });
});
