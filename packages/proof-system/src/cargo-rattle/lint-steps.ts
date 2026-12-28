import type { Result } from '@rattlebell/contract/errors';

import type { SourceLint } from '../proof-system.ts';
import type { CrateInterface } from './crate-interfaces.ts';
import type { ToolReport, ToolReportReader, ToolReportRun } from './diagnostic-lines.ts';
import type { CheckedLogic } from './proof-kit.ts';
import type { ToolPlace, ToolProject } from './tool-project.ts';

import { cutMessage } from '@rattlebell/contract/reported-text';

import { buildLineReader, NO_MORE_TEXT } from './diagnostic-lines.ts';
import { findSourcePlace } from './tool-project.ts';

// The steps of the compiler that lint one crate each. They print for a person: a lint is a text over one or more lines,
// its place, an excerpt of the source, and a blank line, and a last line counts them.

export type LintedCrate = {
  name: string;
  // Relative to the folder of the project, where the step runs.
  rootFilePath: string;
  // Where the step writes what it makes, which nothing reads.
  outputPath: string;
  logic: CheckedLogic;
  interfaces: CrateInterface[];
};

type LintClosing = {
  // Its group, where it has one, is the number of the lints; without one there is none.
  pattern: RegExp;
  // Of the lints it counts.
  level: SourceLint['level'];
};

type LintStep = {
  // As a person starts it.
  commandText: string;
  buildArguments: (crate: LintedCrate) => string[];
  // A lint up to its place, with the groups level, name, message, and suggestion.
  lintPattern: RegExp;
  closings: LintClosing[];
  // Whether it prints nothing at all for a crate without a lint.
  isSilentWithoutLint: boolean;
};

const buildCodeLintArguments = (crate: LintedCrate): string[] =>
{
  return ['lint', '--crate-name', crate.name, '--output', crate.outputPath, crate.rootFilePath];
};

const buildContractLintArguments = (crate: LintedCrate): string[] =>
{
  // Below a file no file can stand. The step reads the contracts right after its lints, so it ends there and proves
  // nothing.
  const missingContractsPath = `${crate.rootFilePath}/none`;

  return [
    'theorem',
    '--lint-contracts',
    '--crate-name',
    crate.name,
    '--output',
    crate.outputPath,
    '--logic-hashes',
    crate.logic.hashesPath,
    '--checked-logic',
    crate.logic.checkedLogicPath,
    ...crate.logic.sources.flatMap((source) => ['--logic', `${source.name}=${source.folderPath}`]),
    ...crate.interfaces.flatMap((crateInterface) =>
    {
      return [
        '--interface',
        crateInterface.interfacePath,
        '--codegen-interface',
        crateInterface.codegenInterfacePath,
        '--contracts',
        missingContractsPath,
      ];
    }),
    crate.rootFilePath,
  ];
};

export const lintSteps: Record<SourceLint['subject'], LintStep> = {
  contract: {
    commandText: 'rattle theorem --lint-contracts',
    buildArguments: buildContractLintArguments,
    lintPattern: /^(?<level>warning)\[(?<name>\w+)\]: (?<message>.+?)(?:\nnote: (?<suggestion>.+))?$/su,
    closings: [
      { pattern: /^(\d+) contract warnings?\. /u, level: 'warning' },
      { pattern: /^note: --lint-contracts found nothing to warn of$/u, level: 'warning' },
    ],
    isSilentWithoutLint: false,
  },
  code: {
    commandText: 'rattle lint',
    buildArguments: buildCodeLintArguments,
    lintPattern: /^(?<level>warning|error): (?<message>.+) \[(?<name>\w+)\]$/u,
    closings: [
      { pattern: /^found (\d+) warnings?$/u, level: 'warning' },
      // It leaves out the warnings that stand beside them.
      { pattern: /^found (\d+) errors?$/u, level: 'error' },
    ],
    isSilentWithoutLint: true,
  },
};

type LintBlockText = {
  kind: 'text';
  // Of every line so far, since its place did not come yet.
  text: string;
};

// The lint is read, and its excerpt goes on.
type LintBlockExcerpt = {
  kind: 'excerpt';
};

type LintFindings = {
  lints: SourceLint[];
  // null between two of them.
  block: LintBlockText | LintBlockExcerpt | null;
};

type LintCount = {
  level: SourceLint['level'];
  count: number;
};

export type LintRun = ToolReportRun<LintFindings, LintCount>;

const blockStartPattern = /^(?:warning|error)\b/u;

const placePattern = /^ +--> (.+):(\d+):(\d+)$/u;

const parseToolPlace = (text: string): ToolPlace | null =>
{
  const [, file, line, column] = placePattern.exec(text) ?? [];

  return file === undefined ? null : { file: file, line: Number(line), column: Number(column) };
};

const parseLint = (text: string, subject: SourceLint['subject']): Omit<SourceLint, 'place'> | null =>
{
  const { level, name, message, suggestion } = lintSteps[subject].lintPattern.exec(text)?.groups ?? {};

  if ((level !== 'warning' && level !== 'error') || name === undefined || message === undefined)
  {
    return null;
  }

  return { name: name, subject: subject, level: level, message: message, suggestion: suggestion ?? null };
};

const parseLintCount = (text: string, closings: LintClosing[]): LintCount | null =>
{
  for (const closing of closings)
  {
    const match = closing.pattern.exec(text);

    if (match !== null)
    {
      return { level: closing.level, count: Number(match[1] ?? 0) };
    }
  }

  return null;
};

// Accounts for every line up to the last one, so a lint of a form that is not known makes the output unreadable and
// never vanishes.
export const buildLintReportReader = (
  toolProject: ToolProject,
  subject: SourceLint['subject'],
): ToolReportReader<LintFindings, LintCount> =>
{
  const step = lintSteps[subject];

  return buildLineReader({
    commandText: step.commandText,
    noFindings: { lints: [], block: null },
    readLine: (report: ToolReport<LintFindings, LintCount>, text) =>
    {
      const { lints, block } = report.findings;

      // What a step says after its count is why it ends, and no lint.
      if (report.end !== null)
      {
        return { kind: 'found', findings: report.findings };
      }

      if (block?.kind === 'text')
      {
        const toolPlace = parseToolPlace(text);

        if (toolPlace === null)
        {
          return blockStartPattern.test(text)
            ? { kind: 'unreadable', cause: `it names no place for "${cutMessage(block.text)}"` }
            : { kind: 'found', findings: { lints: lints, block: { kind: 'text', text: `${block.text}\n${text}` } } };
        }

        const lint = parseLint(block.text, subject);

        if (lint === null)
        {
          return {
            kind: 'unreadable',
            cause: `it holds "${cutMessage(block.text)}", which is no lint of a known form`,
          };
        }

        // The step reads no crate but one of the root.
        const place = findSourcePlace({
          toolProject: toolProject,
          crateName: toolProject.rootCrate.name,
          toolPlace: toolPlace,
        });

        return {
          kind: 'found',
          findings: { lints: [...lints, { ...lint, place: place }], block: { kind: 'excerpt' } },
        };
      }

      if (blockStartPattern.test(text))
      {
        return { kind: 'found', findings: { lints: lints, block: { kind: 'text', text: text } } };
      }

      if (text === '')
      {
        return { kind: 'found', findings: { lints: lints, block: null } };
      }

      if (block?.kind === 'excerpt')
      {
        return { kind: 'found', findings: report.findings };
      }

      const count = parseLintCount(text, step.closings);

      return count === null
        ? { kind: 'unreadable', cause: `it holds the line "${cutMessage(text)}", which has no known form` }
        : { kind: 'ended', end: count };
    },
  });
};

const ERROR_TEXT_PREFIX = 'error: ';

// Every lint of the crate; fails with the cause for which a lint may be missing.
export const readStepLints = (subject: SourceLint['subject'], run: LintRun): Result<SourceLint[], string> =>
{
  const step = lintSteps[subject];
  const { findings, end: lintCount, unreadableCause } = run.report;

  if (unreadableCause !== null)
  {
    return { success: false, error: unreadableCause };
  }

  if (lintCount === null)
  {
    const hasSucceeded = run.end.kind === 'exited' && run.end.exitCode === 0;

    if (step.isSilentWithoutLint && hasSucceeded && findings.lints.length === 0 && findings.block === null)
    {
      return { success: true, value: [] };
    }

    // A step that cannot read the crate ends with an error that has no place.
    return {
      success: false,
      error: findings.block?.kind === 'text'
        ? cutMessage(findings.block.text.replace(ERROR_TEXT_PREFIX, ''))
        : NO_MORE_TEXT,
    };
  }

  const countedLints = findings.lints.filter((lint) => lint.level === lintCount.level);

  if (countedLints.length !== lintCount.count)
  {
    return {
      success: false,
      error:
        `the output of ${step.commandText} cannot be read: it counts ${lintCount.count} lints of the level ${lintCount.level} and holds ${countedLints.length}`,
    };
  }

  return { success: true, value: findings.lints };
};
