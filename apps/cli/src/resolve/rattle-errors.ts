import type { SourcePlace } from '@rattlebell/contract/platform-checks';

import { sourcePlaceSchema } from '@rattlebell/contract/platform-checks';

import { isCrateSourcePath } from './workspace-plan.ts';

type RattleErrorBase = {
  // The first line, without `error: `.
  message: string;
  // Relative to the package; null where Rattle prints none in the sources of the package.
  place: SourcePlace | null;
  // The whole error as Rattle prints it, with each path of the package relative to the package.
  text: string;
};

export type RattleGoal = {
  // As Rattle prints it after the word goal, its line included.
  text: string;
  // Without the function, such as returns.
  name: string;
  statement: string;
  // Its own, else that of its function; null where Rattle prints neither.
  line: number | null;
};

export type RattleErrorGoals = RattleErrorBase & {
  kind: 'goals';
  functionName: string;
  // At least one.
  goals: RattleGoal[];
};

export type RattleErrorHole = RattleErrorBase & {
  kind: 'hole';
  neededType: string;
};

// A bug of the compiler, as Rattle calls it, which no change of the package is sure to mend.
export type RattleErrorCompilerFault = RattleErrorBase & { kind: 'compiler-fault'; };

// Every other error.
export type RattleErrorMistake = RattleErrorBase & { kind: 'mistake'; };

export type RattleError = RattleErrorGoals | RattleErrorHole | RattleErrorCompilerFault | RattleErrorMistake;

export type RattleErrors = {
  errors: RattleError[];
  // Rattle prints a bounded number of errors, then the count of all.
  unprintedErrorCount: number;
};

// The forms of Rattle 3237c14, read from its source and from recorded runs.
const ERROR_START = 'error: ';
const ERROR_COUNT_PATTERN = /^found (\d+) errors?$/u;
const GOALS_MESSAGE_PATTERN = /^`([^`]+)` has goals that /u;
const HOLE_MESSAGE_PATTERN = /^this hole needs `(.+?)`?$/u;
const COMPILER_FAULT_MESSAGE_PATTERN = /^(?:compiler bug|internal error):/u;
// What is known of a goal stands deeper, so a local named goal is none.
const GOAL_LINE_PATTERN = /^ {4}goal ((\S+?)(?:, line (\d+))? : (.+))$/u;
// An arrow leads to the place of the error itself; a note leads from a macro to its call, or to a second place.
const PLACE_LINE_PATTERN = /^( *-->|note: .+ at) (.+):(\d+):(\d+)$/u;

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

const parseGoalLine = (line: string, functionPlace: SourcePlace | null): RattleGoal | null =>
{
  const [, text, name, lineText, statement] = GOAL_LINE_PATTERN.exec(line) ?? [];

  if (text === undefined || name === undefined || statement === undefined)
  {
    return null;
  }

  return {
    text: text,
    name: name,
    statement: statement,
    line: lineText === undefined ? functionPlace?.line ?? null : Number(lineText),
  };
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
  const placeLines = block.detailLines.map((line) => parsePlaceLine(line, bazelPackage));
  const place = placeLines.find((placeLine) => placeLine !== null)?.place ?? null;
  const textLines = block.detailLines.map((line, index) =>
  {
    const placeLine = placeLines[index] ?? null;

    if (placeLine === null)
    {
      return line;
    }

    return `${placeLine.lead} ${placeLine.place.path}:${placeLine.place.line}:${placeLine.place.column}`;
  });
  const base: RattleErrorBase = {
    message: block.message,
    place: place,
    text: [`${ERROR_START}${block.message}`, ...textLines].join('\n').trimEnd(),
  };

  if (COMPILER_FAULT_MESSAGE_PATTERN.test(block.message))
  {
    return { ...base, kind: 'compiler-fault' };
  }

  const neededType = HOLE_MESSAGE_PATTERN.exec(block.message)?.[1];

  if (neededType !== undefined)
  {
    return { ...base, kind: 'hole', neededType: neededType };
  }

  const functionName = GOALS_MESSAGE_PATTERN.exec(block.message)?.[1];
  const goals = block.detailLines.flatMap((line) => parseGoalLine(line, place) ?? []);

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
