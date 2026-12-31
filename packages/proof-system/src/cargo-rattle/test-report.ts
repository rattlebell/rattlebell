import type { Result } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type {
  SourceError,
  TestAnswer,
  TestAnswerTarget,
  TestFailure,
  TestFunctionChoice,
  TestFunctionTarget,
  TestShard,
  TestTarget,
} from '../proof-system.ts';
import type { ToolRunEndFinished } from './diagnostic-lines.ts';
import type { ToolPath } from './tool-places.ts';
import type { ToolCrateLibrary, ToolPlace, ToolProject } from './tool-project.ts';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectResults } from '@rattlebell/contract/errors';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { hasUniqueTexts } from '@rattlebell/contract/unique-texts';
import { versionSchema } from '@rattlebell/contract/versions';
import { z } from 'zod';

import { buildCrateClosures } from '../crate/graph.ts';
import { buildUnreadableCause, locateSourceError, NO_MORE_TEXT, removeProjectFolderPath } from './diagnostic-lines.ts';
import { listPackagePrograms, listRootSourceCrates } from './tool-project.ts';

const toolTestKindSchema = z.enum(['lib', 'bin', 'test']);

// A target as the tool names it, in its options and in its answer.
export type ToolTestTarget = {
  kind: z.output<typeof toolTestKindSchema>;
  // The crate of a library or of a program, and the name of a test file as it is written.
  name: string;
  target: TestFunctionTarget;
};

// In the order in which the tool runs their examples.
const listRootLibraries = (toolProject: ToolProject): ToolCrateLibrary[] =>
{
  return listRootSourceCrates(toolProject)
    .filter((crate) => crate.kind === 'library')
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
};

const buildLibraryTarget = (library: ToolCrateLibrary): ToolTestTarget =>
{
  return {
    kind: 'lib',
    name: library.name,
    target: library.role.kind === 'internal'
      ? { kind: 'internal-crate', name: library.role.folderName }
      : { kind: 'library' },
  };
};

const listEveryTestTarget = (toolProject: ToolProject): ToolTestTarget[] =>
{
  const libraries = listRootLibraries(toolProject).map(buildLibraryTarget);
  const programs = listPackagePrograms(toolProject).map((crate): ToolTestTarget =>
  {
    return { kind: 'bin', name: crate.name, target: { kind: 'program', name: crate.programName } };
  });
  const files = (toolProject.testFiles?.found ?? []).map((name): ToolTestTarget =>
  {
    return { kind: 'test', name: name, target: { kind: 'test-file', name: name } };
  });

  return [...libraries, ...programs, ...files];
};

const isAskedTarget = (toolTarget: ToolTestTarget, target: TestFunctionChoice): boolean =>
{
  switch (target.kind)
  {
    // The tool cannot choose one library of several, so the library stands for its internal crates too.
    case 'library':
      return toolTarget.kind === 'lib';
    case 'program':
    case 'test-file':
      return toolTarget.target.kind === target.kind && toolTarget.target.name === target.name;
  }
};

// The targets whose tests a run asks for, or every one of the root for null. Throws for one the project lacks, which only
// a caller at fault hands in.
export const listToolTestTargets = (toolProject: ToolProject, target: TestFunctionChoice | null): ToolTestTarget[] =>
{
  const targets = listEveryTestTarget(toolProject);

  if (target === null)
  {
    return targets;
  }

  const askedTargets = targets.filter((entry) => isAskedTarget(entry, target));

  if (askedTargets.length === 0)
  {
    const targetText = target.kind === 'library' ? target.kind : `${target.kind} ${target.name}`;

    throw new Error(`The project has no target ${targetText} with tests.`);
  }

  return askedTargets;
};

// One group is the smallest selection the tool accepts. It takes all libraries together and runs
// their examples in a separate call. Program names in the project can differ from the tool's names.
export const selectTestShard = (
  targets: ToolTestTarget[],
  includesExamples: boolean,
  shard: Pick<TestShard, 'index' | 'count'>,
): { targets: ToolTestTarget[]; includesExamples: boolean; shard: TestShard; } =>
{
  const groups: { choice: TestTarget; functions: ToolTestTarget[]; }[] = [];
  const libraries = targets.filter((entry) => entry.kind === 'lib');

  if (libraries.length > 0)
  {
    groups.push({ choice: { kind: 'library' }, functions: libraries });
  }

  const named = targets.flatMap((entry) =>
  {
    const choice = entry.target;

    return choice.kind === 'program' || choice.kind === 'test-file' ? [{ choice: choice, functions: [entry] }] : [];
  });

  for (const kind of ['program', 'test-file'] as const)
  {
    const entries = named.filter((entry) => entry.choice.kind === kind);

    for (const entry of entries.toSorted((left, right) => compareCodeUnits(left.choice.name, right.choice.name)))
    {
      groups.push(entry);
    }
  }

  if (includesExamples)
  {
    groups.push({ choice: { kind: 'documentation' }, functions: [] });
  }

  const selected = groups.filter((_, position) => position % shard.count === shard.index - 1);

  return {
    targets: selected.flatMap((entry) => entry.functions),
    includesExamples: selected.some((entry) => entry.choice.kind === 'documentation'),
    shard: { ...shard, totalCount: groups.length, targets: selected.map((entry) => entry.choice) },
  };
};

const NOTE_PREFIX = 'note: ';
const RETURNED_ERROR_PREFIX = 'Error: ';

// The notes that say no more than that the program panicked.
const panickedNotePattern = /^the (?:example|test) panicked/u;

// The note that says itself why a panic, which stands in the output, is not the expected one.
const otherPanicNotePattern = /^panic did not contain expected string/u;

const LINE_NUMBER_PATTERN = '([1-9]\\d{0,8})';

const PANIC_START_PATTERN = "^(?:thread '.*?' )?panicked";

const placedPanicLineExpression = new RegExp(
  `${PANIC_START_PATTERN} at (.+):${LINE_NUMBER_PATTERN}:${LINE_NUMBER_PATTERN}:$`,
  'u',
);

// How a program words a panic whose place it does not know, such as an overflow in 128-bit arithmetic.
const placelessPanicLineExpression = new RegExp(`${PANIC_START_PATTERN}: (.*)$`, 'su');

// Why a test failed, with what it printed beside that.
type FailureText = Pick<TestFailure, 'message' | 'printedText'>;

// Its message is empty for a panic without a text.
type Panic = FailureText & {
  // null where the program names none.
  place: ToolPlace | null;
  // The line that names the place.
  placeLine: string | null;
};

type PanicStart = Pick<Panic, 'place' | 'placeLine'> & {
  // What the line itself says of the reason; null where that starts below it.
  text: string | null;
};

const readPanicLine = (panicLine: string): PanicStart | null =>
{
  const [, file, line, column] = placedPanicLineExpression.exec(panicLine) ?? [];

  if (file !== undefined)
  {
    return {
      place: { file: file, line: Number(line), column: Number(column) },
      placeLine: panicLine,
      text: null,
    };
  }

  const text = placelessPanicLineExpression.exec(panicLine)?.[1];

  return text === undefined ? null : { place: null, placeLine: null, text: text };
};

// The last panic a program printed; null for a program that printed none.
const findLastPanic = (printedText: string): Panic | null =>
{
  const lines = printedText.split(/\r?\n/u);

  for (const [i, line] of [...lines.entries()].toReversed())
  {
    const panicStart = readPanicLine(line);
    // A test can print the start of a line that names a place itself, which then ends the text.
    const isCutOff = panicStart?.text === null && i === lines.length - 1;

    if (panicStart !== null && !isCutOff)
    {
      const messageLines = [...(panicStart.text === null ? [] : [panicStart.text]), ...lines.slice(i + 1)];

      return {
        place: panicStart.place,
        placeLine: panicStart.placeLine,
        message: messageLines.join('\n').trim(),
        printedText: lines.slice(0, i).join('\n'),
      };
    }
  }

  return null;
};

const findReturnedError = (printedText: string): FailureText | null =>
{
  const lines = printedText.split(/\r?\n/u);
  const errorIndex = lines.findLastIndex((line) => line.startsWith(RETURNED_ERROR_PREFIX));

  return errorIndex === -1
    ? null
    : {
      message: lines.slice(errorIndex).join('\n').trim(),
      printedText: lines.slice(0, errorIndex).join('\n'),
    };
};

type FailedRun = {
  printedText: string;
  // What the tool adds to it; empty for nothing.
  note: string;
};

// The panic for which a test failed. Under any other note the output can hold one that is not the reason, such as that of
// a child the test started.
const findReasonPanic = (failedRun: FailedRun): Panic | null =>
{
  const { note, printedText } = failedRun;
  const isPanicReason = note === '' || panickedNotePattern.test(note) || otherPanicNotePattern.test(note);

  return isPanicReason ? findLastPanic(printedText) : null;
};

const chooseFailureText = (failedRun: FailedRun, panic: Panic | null): FailureText | Panic =>
{
  const { note, printedText } = failedRun;

  if (panic !== null && panic.message !== '' && !otherPanicNotePattern.test(note))
  {
    return panic;
  }

  if (note !== '')
  {
    return { message: note, printedText: printedText };
  }

  return findReturnedError(printedText) ?? { message: NO_MORE_TEXT, printedText: printedText };
};

// The file the tool makes of an example, which is gone after the run.
const exampleFilePattern = /\/cargo-rattle-doc-[^/]+\/example\d+\.r[ts]$/u;

const buildTestFailure = (params: {
  toolProject: ToolProject;
  failedRun: FailedRun;
  // Of an example in the docs, for a failure that names no place in the project; null for a test.
  examplePlace: ToolPlace | null;
}): TestFailure =>
{
  const panic = findReasonPanic(params.failedRun);
  const failureText = chooseFailureText(params.failedRun, panic);
  const locateFailure = (place: ToolPlace | null): SourceError =>
  {
    const knownPlace = place ?? { file: null, line: null, column: null };

    return locateSourceError(params.toolProject, { message: failureText.message, ...knownPlace }).error;
  };
  const panicError = locateFailure(panic?.place ?? null);
  const placeLine = 'placeLine' in failureText ? failureText.placeLine : null;
  const isInExampleFile = exampleFilePattern.test(panic?.place?.file ?? '');
  // Of a panic outside the project, such as in the standard library, nothing but its line says where it was.
  const placeLines = panicError.place === null && placeLine !== null && !isInExampleFile ? [placeLine] : [];

  return {
    ...(panicError.place === null ? locateFailure(params.examplePlace) : panicError),
    printedText: [failureText.printedText, ...placeLines].filter((text) => text !== '').join('\n'),
  };
};

const TEST_REPORT_FORMAT = 1;

const toolTestSchema = z.object({
  target: z.string(),
  kind: toolTestKindSchema,
  name: z.string().min(1),
  outcome: z.enum(['ok', 'failed', 'ignored']),
  // Of a failed test alone.
  output: z.string(),
  note: z.string(),
});

const testReportSchema = z.object({
  format: z.literal(TEST_REPORT_FORMAT),
  success: z.boolean(),
  tests: z.array(toolTestSchema),
});

type ToolTest = z.output<typeof toolTestSchema>;

const buildTestAnswer = (toolProject: ToolProject, target: TestFunctionTarget, test: ToolTest): TestAnswer =>
{
  switch (test.outcome)
  {
    case 'ok':
      return { target: target, name: test.name, outcome: 'passed' };
    case 'ignored':
      return { target: target, name: test.name, outcome: 'left-out', reason: null };
    case 'failed':
    {
      const note = test.note.startsWith(NOTE_PREFIX) ? test.note.slice(NOTE_PREFIX.length) : test.note;
      const failure = buildTestFailure({
        toolProject: toolProject,
        failedRun: { printedText: test.output, note: note.trim() },
        examplePlace: null,
      });

      return { target: target, name: test.name, outcome: 'failed', failure: failure };
    }
  }
};

// The statuses with which the tool ends once it ran every test.
const TESTS_PASSED_EXIT_CODE = 0;
const TEST_FAILED_EXIT_CODE = 101;

// Fails where the status is not the one of what the output says, so the one or the other is not of these tests.
const findEndFault = (end: ToolRunEndFinished, hasFailedTest: boolean): string | null =>
{
  const exitCode = hasFailedTest ? TEST_FAILED_EXIT_CODE : TESTS_PASSED_EXIT_CODE;

  return end.kind === 'exited' && end.exitCode === exitCode
    ? null
    : `cargo-rattle ${formatChildProcessOutcome(end)}, but its output says that ${
      hasFailedTest ? 'a test failed' : 'no test failed'
    }`;
};

const buildUnreadable = (cause: string): { success: false; error: string; } =>
{
  return { success: false, error: buildUnreadableCause(cause) };
};

// The answers of a run of `test --json`; null where it ended without them, as at an error of the sources. Fails with the
// cause for which its output does not count. What a test prints stands above the last line, so none can forge it.
export const readTestReport = (params: {
  toolProject: ToolProject;
  // Those the run asked for.
  targets: ToolTestTarget[];
  end: ToolRunEndFinished;
  // Of stdout; null where the tool wrote nothing there.
  lastOutputLine: string | null;
}): Result<TestAnswer[] | null, string> =>
{
  const json = params.lastOutputLine === null ? undefined : parseJsonText(params.lastOutputLine);

  if (json === undefined)
  {
    return params.end.kind === 'exited' && params.end.exitCode === TESTS_PASSED_EXIT_CODE
      ? buildUnreadable('it does not end with the line that names the tests')
      : { success: true, value: null };
  }

  const report = testReportSchema.safeParse(json);

  if (!report.success)
  {
    return buildUnreadable('the line that ends it has a form that is not known');
  }

  const hasFailedTest = report.data.tests.some((test) => test.outcome === 'failed');

  if (report.data.success === hasFailedTest)
  {
    return buildUnreadable('the line that ends it contradicts itself');
  }

  const endFault = findEndFault(params.end, hasFailedTest);

  if (endFault !== null)
  {
    return { success: false, error: endFault };
  }

  const answers: TestAnswer[] = [];

  for (const test of report.data.tests)
  {
    const target = params.targets.find((entry) => entry.kind === test.kind && entry.name === test.target);

    if (target === undefined)
    {
      return buildUnreadable(`it names the target ${test.kind} ${test.target}, whose tests the run did not ask for`);
    }

    answers.push(buildTestAnswer(params.toolProject, target.target, test));
  }

  return { success: true, value: answers };
};

const docTestCountPattern = /^running (\d+) doc tests?$/u;
const noDocTestsPattern = /^cargo[ -]rattle: no doc tests in /u;

// What the tool says of the examples of one library.
type DocTestBlock = {
  crateName: CrateName;
  // Below the line that names the crate.
  lines: string[];
};

// The blocks of the output, one per library with examples, in the order of their names; null where a count stands above
// every one of them, or where one stands out of order. Any other line below the first is text of the block it stands in.
const splitDocTestBlocks = (outputLines: string[], libraryNames: CrateName[]): DocTestBlock[] | null =>
{
  const crateNamesByLine = new Map(libraryNames.map((name) => [`   Doc-tests ${name}`, name]));
  const blocks: DocTestBlock[] = [];

  for (const line of outputLines)
  {
    const crateName = crateNamesByLine.get(line);
    const [firstBlock] = blocks;
    const lastBlock = blocks.at(-1);

    if (firstBlock === undefined || lastBlock === undefined)
    {
      if (docTestCountPattern.test(line))
      {
        return null;
      }

      if (crateName !== undefined)
      {
        blocks.push({ crateName: crateName, lines: [] });
      }
    }
    // Nothing an example prints stands above the first block, so its library is the first by name of all with a block.
    // A line that names that library again, or one before it, starts no block and is printed text.
    else if (crateName === undefined || compareCodeUnits(crateName, firstBlock.crateName) <= 0)
    {
      lastBlock.lines.push(line);
    }
    // Such as where an example printed the line of a library with a later block, which then stands there twice.
    else if (compareCodeUnits(crateName, lastBlock.crateName) <= 0)
    {
      return null;
    }
    else
    {
      blocks.push({ crateName: crateName, lines: [] });
    }
  }

  return blocks;
};

// Such as `src/lib.rt - volume (line 10)`, or without the item for an example of the whole module.
const docTestNameExpression = new RegExp(`^(.+) - (?:.* )?\\(line ${LINE_NUMBER_PATTERN}\\)$`, 'u');

const docTestOutcomeSchema = z.enum(['ok', 'FAILED', 'ignored']);

const docTestLineExpression = new RegExp(`^test (.+) \\.\\.\\. (${docTestOutcomeSchema.options.join('|')})$`, 'u');

type DocTestCount = {
  count: number;
  // Of the line that says it.
  lineIndex: number;
};

const findDocTestCount = (outputLines: string[]): DocTestCount | null =>
{
  for (const [i, line] of outputLines.entries())
  {
    const countText = docTestCountPattern.exec(line)?.[1];

    if (countText !== undefined)
    {
      return { count: Number(countText), lineIndex: i };
    }
  }

  return null;
};

type DocTest = {
  name: string;
  outcome: z.output<typeof docTestOutcomeSchema>;
};

const readDocTestLine = (line: string): DocTest | null =>
{
  const [, name, outcomeText] = docTestLineExpression.exec(line) ?? [];

  return name === undefined ? null : { name: name, outcome: docTestOutcomeSchema.parse(outcomeText) };
};

const readDocTestPlace = (name: string): ToolPlace | null =>
{
  const [, file, line] = docTestNameExpression.exec(name) ?? [];

  return file === undefined ? null : { file: file, line: Number(line), column: null };
};

// The examples of one library, as the tool answered them.
type DocTestAnswers = {
  crateName: CrateName;
  docTests: DocTest[];
  // In the order of docTests.
  failedNames: string[];
  // What stands below the answers: why each failed one did, and what it printed.
  failureLines: string[];
};

const readDocTestAnswers = (block: DocTestBlock): Result<DocTestAnswers, string> =>
{
  const docTestCount = findDocTestCount(block.lines);

  if (docTestCount === null)
  {
    return buildUnreadable(`it does not say how many doc tests of ${block.crateName} it ran`);
  }

  const { count, lineIndex } = docTestCount;
  // Every answer stands above the first line an example of the block printed.
  const answersEndIndex = lineIndex + 1 + count;
  const docTests = block.lines
    .slice(lineIndex + 1, answersEndIndex)
    .map(readDocTestLine)
    .filter((docTest) => docTest !== null);

  if (docTests.length !== count)
  {
    return buildUnreadable(`it names ${docTests.length} of the ${count} doc tests it ran`);
  }

  return {
    success: true,
    value: {
      crateName: block.crateName,
      docTests: docTests,
      failedNames: docTests.filter((docTest) => docTest.outcome === 'FAILED').map((docTest) => docTest.name),
      failureLines: block.lines.slice(answersEndIndex),
    },
  };
};

// Each example stands in one library, so one that two blocks name was printed by an example.
const hasSharedDocTest = (blocks: DocTestAnswers[]): boolean =>
{
  const names = blocks.flatMap((block) => [...new Set(block.docTests.map((docTest) => docTest.name))]);

  return !hasUniqueTexts(names);
};

// How the first line of the tool below the name of a failed example starts.
const docTestNotePattern =
  /^(?:the example |the build took more than |test did not panic as expected |this example is marked )/u;

// Where the text of the example starts below its name. An example can print the name of a later one, so a name counts
// first where the tool goes on in its own words.
const findDocTestTextIndex = (lines: string[], name: string, searchedFromIndex: number): number | null =>
{
  const textIndexes = lines.flatMap((line, i) =>
  {
    return i >= searchedFromIndex && line === `---- ${name} stdout ----` && lines[i - 1] === '' ? [i + 1] : [];
  });

  return textIndexes.find((i) => docTestNotePattern.test(lines[i] ?? '')) ?? textIndexes[0] ?? null;
};

// Starts the texts of the failed examples of a block, and below them the list of their names.
const DOC_TEST_FAILURES_LINE = 'failures:';
const LISTED_NAME_INDENT = '    ';

// Whether a block ends with the list of its own failed examples, which stands below everything they printed.
const hasFailedNamesAtEnd = (failedNames: string[], lines: string[]): boolean =>
{
  const listIndex = lines.lastIndexOf(DOC_TEST_FAILURES_LINE);
  const listedNames = listIndex === -1
    ? []
    : lines
      .slice(listIndex + 1)
      .filter((line) => line.startsWith(LISTED_NAME_INDENT))
      .map((line) => line.slice(LISTED_NAME_INDENT.length));

  return listedNames.length === failedNames.length && listedNames.every((name, i) => name === failedNames[i]);
};

// What the tool says of each failed example, in the order of their names; null where it lacks one.
const readFailedDocTests = (failedNames: string[], lines: string[]): FailedRun[] | null =>
{
  const textIndexes: number[] = [];

  for (const name of failedNames)
  {
    const textIndex = findDocTestTextIndex(lines, name, textIndexes.at(-1) ?? 0);

    if (textIndex === null)
    {
      return null;
    }

    textIndexes.push(textIndex);
  }

  // The list of the failed names, which holds no such line, follows the last text.
  const listIndex = lines.lastIndexOf(DOC_TEST_FAILURES_LINE);

  return textIndexes.map((textIndex, i) =>
  {
    const nextTextIndex = textIndexes[i + 1];
    // An empty line stands above the name of the next one, and above the list.
    const endIndex = nextTextIndex === undefined ? listIndex - 1 : nextTextIndex - 2;
    const [note = '', ...printedLines] = lines.slice(textIndex, endIndex);

    return { printedText: printedLines.join('\n'), note: note.replace(/:$/u, '') };
  });
};

export const EXAMPLE_CRATE_NAME_TAKEN_REASON =
  'the compiler builds each example in the docs as a crate named `app`, and the project or a package it depends on has that name';

const EXAMPLE_NOT_COMPILED_NOTE = 'the example did not compile';

const exampleCrateNameTakenPattern = /^error: two crates are named `app`$/mu;

// The compilers known to build each example as a crate named `app`.
const appExampleCompilerVersions = [versionSchema.parse('0.1.0-preview.4')];

// Every example of a library is built beside it and the crates below it, so one refusal holds for all of them. An
// example marked `compile_fail` passes for it, though nobody compiled it, so of a compiler known to refuse, the names of
// the crates decide; of any other, what a failed example says.
const isExampleCrateNameTaken = (params: {
  toolProject: ToolProject;
  libraryName: CrateName;
  compilerVersion: Version | null;
  failedRuns: FailedRun[];
}): boolean =>
{
  if (appExampleCompilerVersions.some((version) => version === params.compilerVersion))
  {
    return buildCrateClosures<string>(params.toolProject.crates).get(params.libraryName)?.has('app') ?? false;
  }

  return params.failedRuns.some(({ note, printedText }) =>
  {
    return note === EXAMPLE_NOT_COMPILED_NOTE && exampleCrateNameTakenPattern.test(printedText);
  });
};

const buildDocTestAnswers = (params: {
  toolProject: ToolProject;
  compilerVersion: Version | null;
  block: DocTestAnswers;
  // One for each failed name of the block.
  failedRuns: FailedRun[];
}): TestAnswer[] =>
{
  const failedRunsByName = new Map(params.block.failedNames.map((name, i) => [name, params.failedRuns[i]]));
  const target: TestAnswerTarget = { kind: 'documentation' };
  const exampleCrateNameTaken = isExampleCrateNameTaken({
    toolProject: params.toolProject,
    libraryName: params.block.crateName,
    compilerVersion: params.compilerVersion,
    failedRuns: params.failedRuns,
  });

  return params.block.docTests.map((docTest): TestAnswer =>
  {
    if (docTest.outcome === 'ignored')
    {
      return { target: target, name: docTest.name, outcome: 'left-out', reason: null };
    }

    if (exampleCrateNameTaken)
    {
      return {
        target: target,
        name: docTest.name,
        outcome: 'left-out',
        reason: EXAMPLE_CRATE_NAME_TAKEN_REASON,
      };
    }

    const failedRun = failedRunsByName.get(docTest.name);

    if (failedRun === undefined)
    {
      return { target: target, name: docTest.name, outcome: 'passed' };
    }

    const failure = buildTestFailure({
      toolProject: params.toolProject,
      failedRun: failedRun,
      examplePlace: readDocTestPlace(docTest.name),
    });

    return { target: target, name: docTest.name, outcome: 'failed', failure: failure };
  });
};

// The answers of a run of `test --doc`, which says them in text alone; null where it ended without them. Fails with the
// cause for which its output does not count.
export const readDocTestReport = (params: {
  toolProject: ToolProject;
  projectFolderPath: ToolPath;
  compilerVersion: Version | null;
  end: ToolRunEndFinished;
  // What it wrote to stdout.
  outputLines: string[];
}): Result<TestAnswer[] | null, string> =>
{
  const libraryNames = listRootLibraries(params.toolProject).map((library) => library.name);
  const blocks = splitDocTestBlocks(params.outputLines, libraryNames);

  if (blocks === null)
  {
    return buildUnreadable('it does not name the library of each doc test');
  }

  if (blocks.length === 0)
  {
    const isWithoutDocTests = params.outputLines.some((line) => noDocTestsPattern.test(line));

    return { success: true, value: isWithoutDocTests && findEndFault(params.end, false) === null ? [] : null };
  }

  const answeredBlocks = collectResults(blocks.map(readDocTestAnswers));

  if (!answeredBlocks.success)
  {
    return answeredBlocks;
  }

  const endFault = findEndFault(params.end, answeredBlocks.value.some((block) => block.failedNames.length > 0));

  if (endFault !== null)
  {
    return { success: false, error: endFault };
  }

  const answers: TestAnswer[] = [];

  for (const block of answeredBlocks.value)
  {
    const failureLines = block.failureLines.map((line) => removeProjectFolderPath(line, params.projectFolderPath));
    const failedRuns = readFailedDocTests(block.failedNames, failureLines);

    if (failedRuns === null)
    {
      return buildUnreadable('it does not say why each failed doc test failed');
    }

    // An example can print the line of a library without examples, which cuts its own block in two. The list of the
    // failed names then ends the second part, so this one lacks it.
    if (!hasFailedNamesAtEnd(block.failedNames, failureLines))
    {
      return buildUnreadable(`it does not end the doc tests of ${block.crateName} with those that failed`);
    }

    answers.push(...buildDocTestAnswers({
      toolProject: params.toolProject,
      compilerVersion: params.compilerVersion,
      block: block,
      failedRuns: failedRuns,
    }));
  }

  return hasSharedDocTest(answeredBlocks.value)
    ? buildUnreadable('it names a doc test in more than one library')
    : { success: true, value: answers };
};
