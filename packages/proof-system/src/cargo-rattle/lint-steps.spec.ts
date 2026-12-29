import type { Result } from '@rattlebell/contract/errors';

import type { LintOutcomeLinted, SourceError, SourceLint, SourcesRejected } from '../proof-system.ts';
import type { LintedCrate, LintRun } from './lint-steps.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildLintReportReader, lintSteps, readStepLints } from './lint-steps.ts';
import { compilerBugMessages, readSpecLines, specProjectWithPrograms } from './spec-project.fixtures.ts';
import { toolPathSchema } from './tool-places.ts';
import { buildToolProject } from './tool-project.ts';

const toolProject = buildToolProject(specProjectWithPrograms);

const readLints = (params: {
  subject: SourceLint['subject'];
  lines: string[];
  exitCode: number;
}): Result<LintOutcomeLinted | SourcesRejected, string> =>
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

const contractLint: SourceLint = {
  name: 'always_true',
  subject: 'contract',
  level: 'warning',
  message: 'this clause promises nothing',
  suggestion: 'say what it gives',
  place: { path: 'src/lib.rt', line: 3, column: 14 },
};

// The client of a container engine writes it to the stderr it shares with the step.
const STRAY_LINE = 'WARNING: Error loading config file: open /home/jane/.docker/config.json: permission denied';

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
      value: {
        kind: 'linted',
        lints: [
          unusedVariableLint,
          {
            ...unusedVariableLint,
            level: 'error',
            message: 'unused variable: `count`',
            place: { path: 'src/lib.rt', line: 2, column: 1 },
          },
        ],
      },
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
      value: {
        kind: 'linted',
        lints: [{
          name: 'blind_equality',
          subject: 'contract',
          level: 'warning',
          message: 'this clause says `left` and\n`right` are equal',
          suggestion: 'say it\n\nanother way',
          place: { path: 'bins/serve/src/main.rt', line: 10, column: 9 },
        }],
      },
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

    expect(lints).toEqual({
      success: true,
      value: { kind: 'linted', lints: [{ ...unusedVariableLint, place: null }] },
    });
  });

  it('takes a line of a new lint for its start, also where no blank line ends the excerpt before it', () =>
  {
    const lints = readLints({
      subject: 'code',
      lines: [...unusedVariableLines.slice(0, -1), ...unusedVariableLines, 'found 2 warnings'],
      exitCode: 0,
    });

    expect(lints).toEqual({
      success: true,
      value: { kind: 'linted', lints: [unusedVariableLint, unusedVariableLint] },
    });
  });

  it.each<{ title: string; subject: SourceLint['subject']; lines: string[]; exitCode: number; lint: SourceLint; }>([
    {
      title: 'before the lints of the code',
      subject: 'code',
      lines: [STRAY_LINE, ...unusedVariableLines, 'found 1 warning'],
      exitCode: 0,
      lint: unusedVariableLint,
    },
    {
      title: 'before the lints of the contracts',
      subject: 'contract',
      lines: [STRAY_LINE, ...contractLintLines, ...contractClosingLines],
      exitCode: 1,
      lint: contractLint,
    },
    {
      title: 'between a lint and the count',
      subject: 'contract',
      lines: [...contractLintLines, 'help: read the guide', ...contractClosingLines],
      exitCode: 1,
      lint: contractLint,
    },
  ])('passes over a line that is neither of a lint nor the count, $title', (testCase) =>
  {
    expect(readLints(testCase)).toEqual({ success: true, value: { kind: 'linted', lints: [testCase.lint] } });
  });

  it.each<{ title: string; subject: SourceLint['subject']; lines: string[]; error: SourceError; }>([
    {
      title: 'the step over the contracts names an error of the sources',
      subject: 'contract',
      lines: [
        'error: computing this constant faulted: LossyCast',
        ' --> acme__top/src/lib.rt:1:1',
        '  |',
        '1 | pub const LOW: u8 = 0x1234_u16 as u8;',
        '  | ^',
        '',
        'found 1 error',
      ],
      error: {
        crateName: toolProject.rootCrate.name,
        message: 'computing this constant faulted: LossyCast',
        place: { path: 'src/lib.rt', line: 1, column: 1 },
      },
    },
    {
      title: 'an error lies in a dependency, which answers for it',
      subject: 'code',
      lines: [
        ...unusedVariableLines,
        'error: nothing named `missing` is in scope',
        ...buildExcerptLines('acme__middle/src/lib.rt:2:5'),
        'found 1 error',
      ],
      error: {
        crateName: packageNameSchema.parse('acme__middle'),
        message: 'nothing named `missing` is in scope',
        place: { path: 'src/lib.rt', line: 2, column: 5 },
      },
    },
    {
      title: 'an error carries a code, which its message leaves out',
      subject: 'contract',
      lines: [
        "error[short-lived-value]: a borrowed value doesn't live long enough",
        ...buildExcerptLines('acme__top/src/lib.rt:3:7'),
        'found 1 error',
      ],
      error: {
        crateName: toolProject.rootCrate.name,
        message: "a borrowed value doesn't live long enough",
        place: { path: 'src/lib.rt', line: 3, column: 7 },
      },
    },
  ])('rejects the sources where $title', ({ subject, lines, error }) =>
  {
    expect(readLints({ subject: subject, lines: lines, exitCode: 1 })).toEqual({
      success: true,
      value: { kind: 'sources-rejected', errors: [error] },
    });
  });

  it.each(compilerBugMessages)('fails in the words of the compiler for a bug of its own with a place: %s', (message) =>
  {
    const lints = readLints({
      subject: 'contract',
      lines: [`error: ${message}`, ...buildExcerptLines('acme__top/src/lib.rt:1:1'), 'found 1 error'],
      exitCode: 1,
    });

    expect(lints).toEqual({ success: false, error: message });
  });

  it.each<{ title: string; subject: SourceLint['subject']; lines: string[]; exitCode: number; }>([
    { title: 'rattle lint is silent', subject: 'code', lines: [], exitCode: 0 },
    { title: 'rattle lint is silent behind a stray line', subject: 'code', lines: [STRAY_LINE], exitCode: 0 },
    {
      title: 'the step over the contracts says so',
      subject: 'contract',
      lines: ['note: --lint-contracts found nothing to warn of', CONTRACT_END_LINE],
      exitCode: 1,
    },
  ])('answers no lint where $title', (testCase) =>
  {
    expect(readLints(testCase)).toEqual({ success: true, value: { kind: 'linted', lints: [] } });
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
      title: 'a stray line is the last one, which it names as the cause',
      subject: 'contract',
      lines: [...contractLintLines, 'the engine lost the container'],
      exitCode: 1,
      cause: 'the engine lost the container',
    },
    {
      title: 'a stray line came, and the step went on without its count',
      subject: 'code',
      lines: [STRAY_LINE, ...unusedVariableLines],
      exitCode: 1,
      cause: 'it says no more',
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
    otherCrates: [
      { name: 'acme__base', rootFilePath: 'acme__base/src/lib.rt' },
      { name: 'acme__middle', rootFilePath: 'acme__middle/src/lib.rs' },
    ],
    outputPath: toolPathSchema.parse('/work/temporary/linted'),
    logic: {
      hashesPath: toolPathSchema.parse('/kit/logic.hashes'),
      checkedLogicPath: toolPathSchema.parse('/kit/checked_logic'),
      sources: [{ name: 'std', folderPath: toolPathSchema.parse('/kit/source/std') }],
    },
    interfaces: [{
      interfacePath: toolPathSchema.parse('/std/core.rti'),
      codegenInterfacePath: toolPathSchema.parse('/std/core.rtc'),
    }],
  };

  it('lints the code of a crate by its root file, with those of the other crates', () =>
  {
    expect(lintSteps.code.buildArguments(crate)).toEqual([
      'lint',
      '--crate-name',
      'acme__top',
      '--output',
      '/work/temporary/linted',
      'acme__top/src/lib.rt',
      'acme__base=acme__base/src/lib.rt',
      'acme__middle=acme__middle/src/lib.rs',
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
