import type { Result } from '@rattlebell/contract/errors';

import type { LintOutcomeLinted, SourceLint, SourcesRejected } from '../proof-system.ts';
import type { CrateInterface } from './crate-interfaces.ts';
import type {
  ToolLineEffect,
  ToolReport,
  ToolReportReader,
  ToolReportRun,
  ToolSourceError,
} from './diagnostic-lines.ts';
import type { CheckedLogic } from './proof-kit.ts';
import type { ToolPath } from './tool-places.ts';
import type { ToolPlace, ToolProject } from './tool-project.ts';

import { cutMessage } from '@rattlebell/contract/reported-text';

import { readSourcesRejected } from './build-answer.ts';
import { buildLineReader, ERROR_LINE_PREFIX, NO_MORE_TEXT, readSourceError } from './diagnostic-lines.ts';
import { findSourcePlace } from './tool-project.ts';

// The steps of the compiler that lint one crate each. They print for a person: a lint is a text over one or more lines,
// its place, an excerpt of the source, and a blank line, and a last line counts them. An error of the sources has the
// same form without the name of a lint.

export type CrateRootFile = {
  name: string;
  // Relative to the folder of the project, where the step runs.
  rootFilePath: string;
};

export type LintedCrate = CrateRootFile & {
  // Of every other package of the project. The step says nothing of what a crate marks with #[must_use] or #[deprecated]
  // unless it reads the source of that crate, and code reaches such an item through a crate between them too.
  otherCrates: CrateRootFile[];
  // Where the step writes what it makes, which nothing reads.
  outputPath: ToolPath;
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
  return [
    'lint',
    '--crate-name',
    crate.name,
    '--output',
    crate.outputPath,
    crate.rootFilePath,
    ...crate.otherCrates.map((otherCrate) => `${otherCrate.name}=${otherCrate.rootFilePath}`),
  ];
};

const buildContractLintArguments = (crate: LintedCrate): string[] =>
{
  // Below a file no file can stand. The step reads the contracts right after its lints, so it ends there and proves
  // nothing; it does not start without one --contracts for each --interface.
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

const errorCountPattern = /^found (\d+) errors?$/u;

export const lintSteps: Record<SourceLint['subject'], LintStep> = {
  contract: {
    commandText: 'rattle theorem --lint-contracts',
    buildArguments: buildContractLintArguments,
    lintPattern: /^(?<level>warning)\[(?<name>\w+)\]: (?<message>.+?)(?:\nnote: (?<suggestion>.+))?$/su,
    closings: [
      { pattern: /^(\d+) contract warnings?\. /u, level: 'warning' },
      { pattern: /^note: --lint-contracts found nothing to warn of$/u, level: 'warning' },
      // Of the sources, since no lint of a contract is an error.
      { pattern: errorCountPattern, level: 'error' },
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
      { pattern: errorCountPattern, level: 'error' },
    ],
    isSilentWithoutLint: true,
  },
};

type LintBlockText = {
  kind: 'text';
  // Of every line so far, since its place did not come yet.
  text: string;
};

// The lint or the error is read, and its excerpt goes on.
type LintBlockExcerpt = {
  kind: 'excerpt';
};

type LintFindings = {
  lints: SourceLint[];
  errors: ToolSourceError[];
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

// Some errors carry a code, which names no lint.
const sourceErrorPattern = /^error(?:\[[^\]\n]*\])?: (.+)$/su;

// What a block says once its place came: a lint of the step, or an error of the sources, which has no name of a lint.
const readPlacedBlock = (params: {
  toolProject: ToolProject;
  subject: SourceLint['subject'];
  findings: LintFindings;
  text: string;
  toolPlace: ToolPlace;
}): ToolLineEffect<LintFindings, LintCount> =>
{
  const lint = parseLint(params.text, params.subject);

  if (lint !== null)
  {
    // The step lints no crate but one of the root, also where it reads the source of another.
    const place = findSourcePlace({
      toolProject: params.toolProject,
      crateName: params.toolProject.rootCrate.name,
      toolPlace: params.toolPlace,
    });
    const lints = [...params.findings.lints, { ...lint, place: place }];

    return { kind: 'found', findings: { ...params.findings, lints: lints, block: { kind: 'excerpt' } } };
  }

  const errorMessage = sourceErrorPattern.exec(params.text)?.[1];

  if (errorMessage === undefined)
  {
    return { kind: 'unreadable', cause: `it holds "${cutMessage(params.text)}", which is no lint of a known form` };
  }

  const error = readSourceError(params.toolProject, { ...params.toolPlace, crate: null, message: errorMessage });

  if (!error.success)
  {
    return { kind: 'unreadable', cause: error.error };
  }

  const errors = [...params.findings.errors, error.value];

  return { kind: 'found', findings: { ...params.findings, errors: errors, block: { kind: 'excerpt' } } };
};

// Accounts for every block and for the count, so a lint of a form that is not known makes the output unreadable and
// never vanishes. Any other line is a stray one, such as a warning of the container engine that starts the step.
export const buildLintReportReader = (
  toolProject: ToolProject,
  subject: SourceLint['subject'],
): ToolReportReader<LintFindings, LintCount> =>
{
  const step = lintSteps[subject];

  return buildLineReader({
    commandText: step.commandText,
    noFindings: { lints: [], errors: [], block: null },
    readLine: (report: ToolReport<LintFindings, LintCount>, text) =>
    {
      const findings = report.findings;
      const block = findings.block;

      // What a step says after its count is why it ends, and no lint.
      if (report.end !== null)
      {
        return { kind: 'found', findings: findings };
      }

      if (block?.kind === 'text')
      {
        const toolPlace = parseToolPlace(text);

        if (toolPlace === null)
        {
          return blockStartPattern.test(text)
            ? { kind: 'unreadable', cause: `it names no place for "${cutMessage(block.text)}"` }
            : { kind: 'found', findings: { ...findings, block: { kind: 'text', text: `${block.text}\n${text}` } } };
        }

        return readPlacedBlock({
          toolProject: toolProject,
          subject: subject,
          findings: findings,
          text: block.text,
          toolPlace: toolPlace,
        });
      }

      if (blockStartPattern.test(text))
      {
        return { kind: 'found', findings: { ...findings, block: { kind: 'text', text: text } } };
      }

      if (text === '')
      {
        return { kind: 'found', findings: { ...findings, block: null } };
      }

      if (block?.kind === 'excerpt')
      {
        return { kind: 'found', findings: findings };
      }

      const count = parseLintCount(text, step.closings);

      return count === null ? { kind: 'stray' } : { kind: 'ended', end: count };
    },
  });
};

// Every lint of the crate, or the errors for which the step rejects the sources; fails with the cause for which a lint
// may be missing.
export const readStepLints = (
  subject: SourceLint['subject'],
  run: LintRun,
): Result<LintOutcomeLinted | SourcesRejected, string> =>
{
  const step = lintSteps[subject];
  const { findings, end: lintCount, unreadableCause, strayLine } = run.report;

  if (unreadableCause !== null)
  {
    return { success: false, error: unreadableCause };
  }

  const rejected = readSourcesRejected(findings.errors);

  if (!rejected.success)
  {
    return rejected;
  }

  if (rejected.value !== null)
  {
    return { success: true, value: rejected.value };
  }

  if (lintCount === null)
  {
    const hasSucceeded = run.end.kind === 'exited' && run.end.exitCode === 0;

    if (step.isSilentWithoutLint && hasSucceeded && findings.lints.length === 0 && findings.block === null)
    {
      return { success: true, value: { kind: 'linted', lints: [] } };
    }

    // A step that cannot read the crate ends with an error that has no place.
    const lastText = findings.block?.kind === 'text'
      ? findings.block.text.replace(ERROR_LINE_PREFIX, '')
      : strayLine ?? NO_MORE_TEXT;

    return { success: false, error: cutMessage(lastText) };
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

  return { success: true, value: { kind: 'linted', lints: findings.lints } };
};
