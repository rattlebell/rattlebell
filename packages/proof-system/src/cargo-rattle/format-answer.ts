import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { Result } from '@rattlebell/contract/errors';
import type { SourceLanguage } from '@rattlebell/contract/source-language';

import type { FormatAnswer, SourceText, SourceTextPlace } from '../proof-system.ts';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { cutMessage } from '@rattlebell/contract/reported-text';
import { z } from 'zod';

import { NO_MORE_TEXT } from './diagnostic-lines.ts';

type Formatter = {
  // At the root of the toolchain.
  fileName: string;
  commandArguments: string[];
  copyExtension: string;
};

// rattle_format reads .rt and .rs alike, so every copy of a Rattle text is a .rt.
export const formatters: Record<SourceLanguage, Formatter> = {
  rattle: { fileName: 'rattle_format', commandArguments: [], copyExtension: '.rt' },
  antt: { fileName: 'antt', commandArguments: ['fmt'], copyExtension: '.antt' },
};

export const getCopyName = (language: SourceLanguage, position: number): string =>
{
  return `${position}${formatters[language].copyExtension}`;
};

export type PreparedTextReady = {
  kind: 'ready';
  // What the formatter takes.
  content: Uint8Array;
  // Whether the lines of the source end in CRLF where those of content end in LF.
  hasTurnedLineEnds: boolean;
};

type PreparedTextRefused = {
  kind: 'refused';
  answer: FormatAnswer;
};

export type PreparedText = PreparedTextReady | PreparedTextRefused;

const buildRefusedText = (message: string, place: SourceTextPlace | null): PreparedTextRefused =>
{
  return { kind: 'refused', answer: { kind: 'rejected', message: message, place: place } };
};

const decodeText = (content: Uint8Array): string | null =>
{
  try
  {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  }
  catch
  {
    return null;
  }
};

const lineEndExpression = /\r\n|\r|\n/gu;

const prepareRattleText = (source: SourceText, text: string): PreparedText =>
{
  let firstLineEnd: string | null = null;
  let line = 1;
  let lineStartIndex = 0;

  for (const match of text.matchAll(lineEndExpression))
  {
    const lineEnd = match[0];
    const place = { line: line, column: Array.from(text.slice(lineStartIndex, match.index)).length + 1 };

    if (lineEnd === '\r')
    {
      return buildRefusedText('a carriage return stands here without a line feed: remove it', place);
    }

    if (firstLineEnd !== null && lineEnd !== firstLineEnd)
    {
      return buildRefusedText(
        'this line ends in another way than those before it: end all lines in LF, or all in CRLF',
        place,
      );
    }

    firstLineEnd = lineEnd;
    line += 1;
    lineStartIndex = match.index + lineEnd.length;
  }

  return firstLineEnd === '\r\n'
    ? { kind: 'ready', content: new TextEncoder().encode(text.replaceAll('\r\n', '\n')), hasTurnedLineEnds: true }
    : { kind: 'ready', content: source.content, hasTurnedLineEnds: false };
};

// antt refuses a carriage return and a byte order mark by itself, and rattle_format a byte order mark.
export const prepareText = (source: SourceText): PreparedText =>
{
  const text = decodeText(source.content);

  if (text === null)
  {
    return buildRefusedText('the text is not valid UTF-8', null);
  }

  return source.language === 'rattle'
    ? prepareRattleText(source, text)
    : { kind: 'ready', content: source.content, hasTurnedLineEnds: false };
};

// Fails with the cause for which the text of a formatter cannot stand for the source.
export const restoreText = (
  prepared: Pick<PreparedTextReady, 'hasTurnedLineEnds'>,
  formattedContent: Uint8Array,
): Result<Uint8Array, string> =>
{
  if (!prepared.hasTurnedLineEnds)
  {
    return { success: true, value: formattedContent };
  }

  const text = decodeText(formattedContent);

  if (text === null)
  {
    return { success: false, error: 'it wrote a text that is not valid UTF-8' };
  }

  if (text.includes('\r'))
  {
    return { success: false, error: 'it wrote a carriage return into a text that had none' };
  }

  return { success: true, value: new TextEncoder().encode(text.replaceAll('\n', '\r\n')) };
};

const buildBaseMounts = (toolchainFolderPath: string): Record<string, string> =>
{
  return { std: `${toolchainFolderPath}/lib`, native: `${toolchainFolderPath}/lib/native` };
};

// The text of the antt-project.json beside the copies, off which antt finds the modules a copy uses.
export const buildAnttProject = (params: {
  toolchainFolderPath: string;
  // By the name of the module, the folder that holds its own antt-project.json.
  kitModuleProjectPaths: Record<string, string>;
}): string =>
{
  return JSON.stringify({
    name: 'sources',
    src: '.',
    mounts: { ...buildBaseMounts(params.toolchainFolderPath), ...params.kitModuleProjectPaths },
  });
};

// It mounts no other module of the kit, since antt refuses the cycle of mounts that makes.
export const buildKitModuleProject = (params: {
  toolchainFolderPath: string;
  name: string;
  sourceFolderPath: string;
}): string =>
{
  return JSON.stringify({
    name: params.name,
    src: params.sourceFolderPath,
    mounts: buildBaseMounts(params.toolchainFolderPath),
  });
};

const recipeSchema = z.array(z.object({ args: z.array(z.string()) }));

// No part of the path starts with a dot, so none leads out of the folder of the kit.
const kitModuleExpression = /^(Rattle[A-Za-z0-9]*)=([\w+][\w+.-]*(?:\/[\w+][\w+.-]*)*)$/u;

// The modules of the logic in the recipe of a proof kit: by its name, the folder of each, relative to the sources of the
// kit. Empty for a text of another form.
export const readKitModuleFolders = (recipeText: string): Record<string, string> =>
{
  const recipe = recipeSchema.safeParse(parseJsonText(recipeText));

  if (!recipe.success)
  {
    return {};
  }

  const modules = recipe.data.flatMap((step) => step.args).flatMap((argument): [string, string][] =>
  {
    const [, name, relativePath] = kitModuleExpression.exec(argument) ?? [];

    return name === undefined || relativePath === undefined ? [] : [[name, relativePath]];
  });

  return Object.fromEntries(modules);
};

type FormatterLineAnswer = {
  kind: 'answer';
  copyName: string;
  answer: FormatAnswer;
};

// The machine or the formatter failed, which says nothing about a text.
type FormatterLineFault = {
  kind: 'fault';
  // null where the line starts with the name of none.
  copyName: string | null;
  line: string;
};

// Such as one of Docker that pulls its image.
type FormatterLineOther = {
  kind: 'other';
};

export type FormatterLine = FormatterLineAnswer | FormatterLineFault | FormatterLineOther;

const copyLineExpression = /^(?:error: )?(\d+\.(?:rt|antt))(?![\w.])(.*)$/u;
const machineFaultExpression = /\(os error \d+\)$/u;
const ownErrorExpression = /^(?:error|antt):/u;
const missingOperatorsExpression = /^not formatted: .*fixities of operators/u;
// What antt could not read, and the line of the text that names it.
const missingModuleExpression = / at `([^`]+)` \(line (\d+)\)/u;
// antt names 1:12 and rattle_format line 1.
const placeExpression = /^(?:(\d+):(\d+)|line (\d+)): */u;

// In place of the words of antt, which go on to the names and paths of the project the adapter wrote around the copies.
const formatMissingOperators = (text: string): string =>
{
  const [, moduleName, line] = missingModuleExpression.exec(text) ?? [];
  const missingText = moduleName === undefined || line === undefined
    ? 'those of a module the text uses'
    : `${moduleName}, which line ${line} uses`;

  return cutMessage(`the formatter breaks lines by the fixities of operators, and it cannot read ${missingText}`);
};

const readCopyAnswer = (text: string): FormatAnswer =>
{
  if (missingOperatorsExpression.test(text))
  {
    return { kind: 'unsupported', message: formatMissingOperators(text) };
  }

  const [placeText, anttLine, anttColumn, rattleLine] = placeExpression.exec(text) ?? [];
  const line = anttLine ?? rattleLine;

  return {
    kind: 'rejected',
    message: cutMessage(text.slice(placeText?.length ?? 0)),
    place: line === undefined ? null : { line: Number(line), column: Number(anttColumn ?? 1) },
  };
};

// Reads a line of stderr of a formatter that was given the copies.
export const readFormatterLine = (line: string, copyNames: ReadonlySet<string>): FormatterLine =>
{
  const [, copyName, textBehindName] = copyLineExpression.exec(line) ?? [];

  if (copyName !== undefined && textBehindName !== undefined && copyNames.has(copyName))
  {
    return machineFaultExpression.test(line)
      ? { kind: 'fault', copyName: copyName, line: line }
      : { kind: 'answer', copyName: copyName, answer: readCopyAnswer(textBehindName.replace(/^:? */u, '')) };
  }

  return ownErrorExpression.test(line) ? { kind: 'fault', copyName: null, line: line } : { kind: 'other' };
};

// The answers of a run by the name of the copy, without those of the copies no line names, which are laid out. Fails with
// the line that says best why the run is no answer.
export const readFormatterRun = (params: {
  outcome: ChildProcessOutcome;
  // In the order they came.
  lines: FormatterLine[];
  // Of stderr, whatever it says; null where the formatter wrote none.
  lastLine: string | null;
}): Result<ReadonlyMap<string, FormatAnswer>, string> =>
{
  const answers = new Map<string, FormatAnswer>();

  for (const line of params.lines)
  {
    if (line.kind === 'fault')
    {
      return { success: false, error: cutMessage(line.line) };
    }

    if (line.kind === 'answer' && !answers.has(line.copyName))
    {
      answers.set(line.copyName, line.answer);
    }
  }

  const outcome = params.outcome;
  const hasEnded = outcome.kind === 'exited'
    && (outcome.exitCode === 0 || (outcome.exitCode === 1 && answers.size > 0));

  return hasEnded
    ? { success: true, value: answers }
    : { success: false, error: cutMessage(params.lastLine ?? NO_MORE_TEXT) };
};
