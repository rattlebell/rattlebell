import type { SourcePlace } from '@rattlebell/contract/platform-checks';

import { sourcePlaceSchema } from '@rattlebell/contract/platform-checks';

import { formatSourcePlace } from './refusal-text.ts';
import { isCrateSourcePath } from './workspace-plan.ts';

type RattleErrorBase = {
  // The first line, without `error: `, with each path of the package relative to the package.
  message: string;
  // Relative to the package; null where Rattle prints none in the sources of the package.
  place: SourcePlace | null;
  // The whole error as Rattle prints it, with each path in its message and its places relative to the package.
  text: string;
};

type RattleGoal = {
  // As Rattle prints it after the word goal, its line included. A comment in a clause ends a line of it, and of the
  // statement.
  text: string;
  // Without the function, such as returns.
  name: string;
  statement: string;
  // Null where Rattle prints none for the goal itself.
  line: number | null;
};

type RattleErrorGoals = RattleErrorBase & {
  kind: 'goals';
  functionName: string;
  // At least one.
  goals: RattleGoal[];
};

type RattleErrorHole = RattleErrorBase & {
  kind: 'hole';
  // Without the notes Rattle prints on it, such as that a name in it is not in scope.
  neededType: string;
};

// A bug of the compiler, as Rattle calls it, which no change of the package is sure to mend.
type RattleErrorCompilerFault = RattleErrorBase & { kind: 'compiler-fault'; };

// Every other error.
export type RattleErrorMistake = RattleErrorBase & { kind: 'mistake'; };

export type RattleError = RattleErrorGoals | RattleErrorHole | RattleErrorCompilerFault | RattleErrorMistake;

type RattleErrors = {
  errors: RattleError[];
  // Rattle prints a bounded number of errors, then the count of all.
  unprintedErrorCount: number;
};

// The forms of Rattle 3237c14, read from its source and from recorded runs.
const ERROR_START = 'error: ';
const ERROR_COUNT_PATTERN = /^found (\d+) errors?$/u;
const GOALS_MESSAGE_PATTERN = /^`([^`]+)` has goals that /u;
const HOLE_MESSAGE_PATTERN = /^this hole needs `(.+?)(`?)$/u;
// The marks below the source line, after which the further lines of a wide type stand.
const EXCERPT_END_PATTERN = /^ *\| *\^+$/u;
// The notes on a type stand below it, and only they hold backticks, in pairs on one line. So the first backtick without a
// partner closes the type, and only at the end of a line.
const HOLE_TYPE_REST_PATTERN = /^([^`]*(?:`[^`\n]*`[^`]*)*)`(?:\n|$)/u;
const HOLE_TYPE_NOTE_PATTERN = /\n *\(.*`.*/gu;
const COMPILER_FAULT_MESSAGE_PATTERN = /^(?:(?:a )?compiler bug\b|internal error\b|internal:)/u;
// Every line below the message and the excerpt of the source stands this deep.
const DETAIL_INDENTATION_PATTERN = /^ {4}/u;
// What is known of a goal stands deeper, so a local named goal is none.
const GOAL_LINE_PATTERN = /^ {4}goal ((\S+?)(?:, line (\d+))? : (.+))$/u;
const CLAUSE_START = '⟦';
const CLAUSE_END = '⟧';
const COMMENT_START = '--';
// An arrow leads to the place of the error itself; a note leads from a macro to its call, or to a second place.
const PLACE_LINE_PATTERN = /^( *-->|note: .+ at) (.+):(\d+):(\d+)$/u;
// A path in a message ends at a blank, a quote, or a mark, such as in "can't read spikes/src/extra.rt: No such file".
const MESSAGE_WORD_PATTERN = /[^\s`'",;:()]+/gu;

// The path Rattle prints leads to the workspace folder of the crate, its Bazel package; the first folder of that name
// after which a source path of the package follows ends that lead.
const findPackageRelativePath = (printedPath: string, bazelPackage: string): string | null =>
{
  const segments = printedPath.split('/');

  for (const [index, segment] of segments.entries())
  {
    if (segment !== bazelPackage)
    {
      continue;
    }

    const relativePath = segments.slice(index + 1).join('/');

    if (isCrateSourcePath(relativePath))
    {
      return relativePath;
    }
  }

  return null;
};

type PlaceLine = {
  lead: string;
  place: SourcePlace;
};

// Null for a line that names no place in the sources of the package.
const parsePlaceLine = (line: string, bazelPackage: string): PlaceLine | null =>
{
  const [, lead, printedPath, lineText, columnText] = PLACE_LINE_PATTERN.exec(line) ?? [];

  if (lead === undefined || printedPath === undefined)
  {
    return null;
  }

  const place = sourcePlaceSchema.safeParse({
    path: findPackageRelativePath(printedPath, bazelPackage),
    line: Number(lineText),
    column: Number(columnText),
  });

  return place.success ? { lead: lead, place: place.data } : null;
};

const toPackageRelativeMessage = (message: string, bazelPackage: string): string =>
{
  return message.replaceAll(MESSAGE_WORD_PATTERN, (word) => findPackageRelativePath(word, bazelPackage) ?? word);
};

// The lines as they follow a first one, each after a line break and without the indentation of a detail.
const joinFurtherLines = (detailLines: string[]): string =>
{
  return detailLines.map((line) => `\n${line.replace(DETAIL_INDENTATION_PATTERN, '')}`).join('');
};

// How many more clauses the line opens than it closes; the brackets of a comment are none.
const countOpenedClauses = (line: string): number =>
{
  const [code = ''] = line.split(COMMENT_START, 1);

  return code.split(CLAUSE_START).length - code.split(CLAUSE_END).length;
};

// Rattle joins the lines of a clause except after one with a comment, so a goal ends with the line that closes its last
// clause. One that nothing closes before the next goal keeps its first line alone.
const findGoalEndIndex = (detailLines: string[], startIndex: number): number =>
{
  let openClauseCount = 0;

  for (const [offset, line] of detailLines.slice(startIndex).entries())
  {
    if (offset > 0 && GOAL_LINE_PATTERN.test(line))
    {
      return startIndex;
    }

    openClauseCount += countOpenedClauses(line);

    if (openClauseCount <= 0)
    {
      return startIndex + offset;
    }
  }

  return startIndex;
};

// Null for a line that starts no goal.
const parseGoal = (detailLines: string[], startIndex: number): RattleGoal | null =>
{
  const [, text, name, lineText, statement] = GOAL_LINE_PATTERN.exec(detailLines[startIndex] ?? '') ?? [];

  if (text === undefined || name === undefined || statement === undefined)
  {
    return null;
  }

  const furtherText = joinFurtherLines(
    detailLines.slice(startIndex + 1, findGoalEndIndex(detailLines, startIndex) + 1),
  );

  return {
    text: `${text}${furtherText}`,
    name: name,
    statement: `${statement}${furtherText}`,
    line: lineText === undefined ? null : Number(lineText),
  };
};

// Null for a message of no hole. A type that nothing closes keeps its first line alone.
const parseNeededType = (message: string, detailLines: string[]): string | null =>
{
  const [, firstLine, closingBacktick] = HOLE_MESSAGE_PATTERN.exec(message) ?? [];

  if (firstLine === undefined)
  {
    return null;
  }

  const excerptEndIndex = detailLines.findIndex((line) => EXCERPT_END_PATTERN.test(line));

  if (closingBacktick !== '' || excerptEndIndex === -1)
  {
    return firstLine;
  }

  const textBelowExcerpt = joinFurtherLines(detailLines.slice(excerptEndIndex + 1));
  const typeRest = HOLE_TYPE_REST_PATTERN.exec(textBelowExcerpt)?.[1] ?? '';

  return `${firstLine}${typeRest.replaceAll(HOLE_TYPE_NOTE_PATTERN, '')}`;
};

type ErrorBlock = {
  message: string;
  detailLines: string[];
};

const splitErrorBlocks = (lines: string[]): ErrorBlock[] =>
{
  const blocks: ErrorBlock[] = [];

  for (const line of lines)
  {
    if (line.startsWith(ERROR_START))
    {
      blocks.push({ message: line.slice(ERROR_START.length), detailLines: [] });

      continue;
    }

    blocks.at(-1)?.detailLines.push(line);
  }

  return blocks;
};

const parseErrorBlock = (block: ErrorBlock, bazelPackage: string): RattleError =>
{
  const message = toPackageRelativeMessage(block.message, bazelPackage);
  const placeLines = block.detailLines.map((line) => parsePlaceLine(line, bazelPackage));
  const place = placeLines.find((placeLine) => placeLine !== null)?.place ?? null;
  const textLines = block.detailLines.map((line, index) =>
  {
    const placeLine = placeLines[index] ?? null;

    if (placeLine === null)
    {
      return line;
    }

    return `${placeLine.lead} ${formatSourcePlace(placeLine.place)}`;
  });
  const base: RattleErrorBase = {
    message: message,
    place: place,
    text: [`${ERROR_START}${message}`, ...textLines].join('\n').trimEnd(),
  };

  if (COMPILER_FAULT_MESSAGE_PATTERN.test(message))
  {
    return { ...base, kind: 'compiler-fault' };
  }

  const neededType = parseNeededType(message, block.detailLines);

  if (neededType !== null)
  {
    return { ...base, kind: 'hole', neededType: neededType };
  }

  const functionName = GOALS_MESSAGE_PATTERN.exec(message)?.[1];
  const goals = block.detailLines.flatMap((_, index) => parseGoal(block.detailLines, index) ?? []);

  if (functionName !== undefined && goals.length > 0)
  {
    return { ...base, kind: 'goals', functionName: functionName, goals: goals };
  }

  return { ...base, kind: 'mistake' };
};

// The errors of the text in their order; none for a text of another form. bazelPackage is the folder of the crate in the
// workspace.
export const parseRattleErrors = (text: string, bazelPackage: string): RattleErrors =>
{
  const lines = text.split('\n');
  const countLineIndex = lines.findIndex((line) => ERROR_COUNT_PATTERN.test(line));
  const errorLines = countLineIndex === -1 ? lines : lines.slice(0, countLineIndex);
  const errors = splitErrorBlocks(errorLines).map((block) => parseErrorBlock(block, bazelPackage));
  const errorCount = Number(ERROR_COUNT_PATTERN.exec(lines[countLineIndex] ?? '')?.[1] ?? errors.length);

  return { errors: errors, unprintedErrorCount: Math.max(0, errorCount - errors.length) };
};
