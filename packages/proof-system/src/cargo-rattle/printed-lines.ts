import type { FunctionCounts } from '../proof-system.ts';

// What cargo-rattle prints for a person and in no fixed form, so each reading here has to do without its line.

// The tool ends the word of a step at this column, as cargo does.
const STEP_WORD_WIDTH = 12;

const stepLinePattern = /^( +(?:Compiling|Finished|Checking|Proving|Proved|Made|Running)) /u;

const functionCountsPattern =
  /^note: of (\d+) functions?: (\d+) proved by `cargo rattle prove`, (\d+) with a contract that no proof covers, (\d+) with no contract, (\d+) foreign$/u;

// The notes that say the same of each run, or what the answer of the run says too, by how they start and end.
const routineNotePatterns = [
  // bell prove names bell check for a verdict. The tool suggests a command outside bell on a cache hit.
  /^ {6}Reused what antt kept of \d+ steps? of an earlier run \(for a verdict that others rely on, run `cargo rattle prove --no-cache`, which starts from nothing\)$/u,
  /^note: nothing was proved, so the program comes with no guarantee\.$/u,
  /^note: nothing was proved: this read the code and checked its types, not its contracts; .* proves them(?:, on Linux only)?\.$/u,
  // Of each crate of a release build, where no build has a proof behind it.
  /^note: this code is specialized, so no theorem covers it$/u,
  /^note: assumed and not proved: .* the standard library's contracts \(rattle\/docs\/THREAT_MODEL\.md\)$/u,
  /^note: `cargo rattle status` lists every function; .* gives the same for tools$/u,
  /^note: this is plain Rattle: .* Code of the standard library is never checked here\.$/u,
  /^note: this proof is for no features \(another feature set is another program\)\.$/u,
  /^note: this rests on this compiler's own checker, .* and nothing about whether they say enough: read them\.$/u,
  /^note: proved up to assumptions: \d+ foreign functions? \([^)]*\) .*; `cargo rattle status` lists them$/u,
  // bell says this itself after each proof, and names `bell test`, the command its reader has.
  /^note: `prove` ran no tests, and this package .*: a test that fails need not stop a proof\. Run them with `cargo rattle test`\.$/u,
  /^note: tests ran, and nothing was proved\. .* proves the contracts for all of them\.$/u,
];

// The lines at the end of a run of tests that name its targets with a failed test, each of which the answer holds.
const failedTargetPatterns = [
  /^error: test failed, to rerun pass `--(?:lib|(?:bin|test) \S+)`$/u,
  /^error: \d+ targets failed:$/u,
  /^ {4}`--(?:lib|(?:bin|test) \S+)`$/u,
];

const isStepLine = (line: string): boolean =>
{
  return stepLinePattern.exec(line)?.[1]?.length === STEP_WORD_WIDTH;
};

// From 0.1.0-preview.4 on, the tool writes its name as cargo-rattle where PATH holds no cargo. The patterns above know
// the other spelling alone.
const restoreCargoSpelling = (line: string): string =>
{
  return line.replaceAll('`cargo-rattle ', '`cargo rattle ');
};

// The counts of the line that holds them; null for any other line, and for counts that do not add up.
export const readFunctionCounts = (line: string): FunctionCounts | null =>
{
  const match = functionCountsPattern.exec(restoreCargoSpelling(line));

  if (match === null)
  {
    return null;
  }

  const [total = 0, proved = 0, contractWithoutProof = 0, withoutContract = 0, foreign = 0] = match
    .slice(1)
    .map(Number);

  return proved + contractWithoutProof + withoutContract + foreign === total
    ? {
      total: total,
      proved: proved,
      contractWithoutProof: contractWithoutProof,
      withoutContract: withoutContract,
      foreign: foreign,
    }
    : null;
};

// The counts among the lines of a build; null where none of them holds any.
export const findFunctionCounts = (lines: string[]): FunctionCounts | null =>
{
  return lines.map(readFunctionCounts).find((counts) => counts !== null) ?? null;
};

// Whether the line is known to say nothing the answer of the run does not. Any other line may need its reader.
export const isRoutineLine = (line: string): boolean =>
{
  return isStepLine(line)
    || readFunctionCounts(line) !== null
    || failedTargetPatterns.some((pattern) => pattern.test(line))
    || routineNotePatterns.some((pattern) => pattern.test(restoreCargoSpelling(line)));
};
