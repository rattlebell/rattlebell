import type { BellResult } from '@rattlebell/contract/errors';

import { cutText } from '@rattlebell/contract/cut-text';
import { getJsonByteCount, listFittingEntries } from '@rattlebell/contract/json-text';

// The clients cut or refuse an answer of more than about 20,000 to 50,000 characters, so an answer holds a result of this
// size, and beside it only the few notices and lines the bounds below let through.
const RESULT_MAX_BYTES = 24_000;

// The fields of a result beside its list.
const BESIDE_LIST_MAX_BYTES = 3000;

const PAGE_MAX_BYTES = RESULT_MAX_BYTES - BESIDE_LIST_MAX_BYTES;

// Less than a page, so the first entry of a page always fits it and each call gets further in the list.
const ENTRY_MAX_BYTES = 20_000;

// The most entries of one page, for every list but that of a proof, whose entries are long.
export const ENTRIES_MAX_COUNT = 50;

const NOTICES_MAX_COUNT = 20;

const COMPILER_LINES_MAX_COUNT = 40;

const LINE_MAX_LENGTH = 500;

const MESSAGE_MAX_LENGTH = 4000;

export type AnswerFields = Record<string, unknown>;

// A result with one long list, which a call reads page by page.
export type AnswerList = {
  // The field of the result that holds the entries.
  key: string;
  // Of an entry, as trustedKeys of the plan.
  trustedKeys: string[];
  // The most entries of one answer.
  maxCount: number;
  // How a call asks for less, such as by naming one function.
  hint: string;
};

// What a tool says of its result, so that one place bounds every answer and marks what a stranger wrote.
export type AnswerPlan = {
  // The fields bell computed, and the names, versions, and places publishers pick. Every other field stands below
  // `untrusted`, also one a later version of the result adds.
  trustedKeys: string[];
  // null for a result without a list to page.
  list: AnswerList | null;
  // Where the whole stands, such as in the output of `bell prove --json`.
  wholeHint: string;
};

type LeftOutEntries = {
  kind: 'entries';
  count: number;
  // The `start` of the call that answers the next ones.
  nextStart: number;
  hint: string;
};

type LeftOutFields = {
  kind: 'fields';
  // Of the result. The key of its list stands here where an entry of the page lost a field, which that entry names as
  // leftOutFields.
  names: string[];
  hint: string;
};

type LeftOutText = {
  // Whole notices, whole lines of the compiler, and texts of either or of an error whose end is cut.
  kind: 'notices' | 'compiler-output' | 'text';
  count: number;
  hint: string;
};

type LeftOut = LeftOutEntries | LeftOutFields | LeftOutText;

export type Answer = {
  isError: boolean;
  document: AnswerFields;
};

type FittedFields = {
  fields: AnswerFields;
  leftOutNames: string[];
};

// Takes out whole fields, the largest first, until the rest fits, so that no text such as a proof is ever cut.
const fitFields = (fields: AnswerFields, maxBytes: number): FittedFields =>
{
  const largestNames = Object.keys(fields)
    .map((name) => ({ name: name, bytes: getJsonByteCount({ [name]: fields[name] }) }))
    .toSorted((left, right) => right.bytes - left.bytes)
    .map((field) => field.name);
  const leftOutNames: string[] = [];
  let fitted = fields;

  for (const name of largestNames)
  {
    if (getJsonByteCount(fitted) <= maxBytes)
    {
      break;
    }

    leftOutNames.push(name);
    fitted = Object.fromEntries(Object.entries(fields).filter(([key]) => !leftOutNames.includes(key)));
  }

  return { fields: fitted, leftOutNames: leftOutNames };
};

const splitUntrusted = (fields: AnswerFields, trustedKeys: string[]): AnswerFields =>
{
  const known = Object.entries(fields).filter(([, value]) => value !== undefined);
  const trusted = Object.fromEntries(known.filter(([key]) => trustedKeys.includes(key)));
  const untrusted = Object.fromEntries(known.filter(([key]) => !trustedKeys.includes(key)));

  return Object.keys(untrusted).length === 0 ? trusted : { ...trusted, untrusted: untrusted };
};

const buildEntry = (fields: AnswerFields, trustedKeys: string[]): AnswerFields =>
{
  const fitted = fitFields(fields, ENTRY_MAX_BYTES);
  const entry = splitUntrusted(fitted.fields, trustedKeys);

  return fitted.leftOutNames.length === 0 ? entry : { ...entry, leftOutFields: fitted.leftOutNames };
};

type AnswerPart = {
  fields: AnswerFields;
  leftOut: LeftOut[];
};

const listEntries = (result: AnswerFields, list: AnswerList): AnswerFields[] =>
{
  const entries = result[list.key];

  if (!Array.isArray(entries))
  {
    throw new Error(`The result of a tool holds no list ${list.key}.`);
  }

  return entries as AnswerFields[];
};

const buildPage = (params: { result: AnswerFields; list: AnswerList; wholeHint: string; start: number; }): AnswerPart =>
{
  const entries = listEntries(params.result, params.list);
  const page = listFittingEntries(
    entries
      .slice(params.start, params.start + params.list.maxCount)
      .map((entry) => buildEntry(entry, params.list.trustedKeys)),
    PAGE_MAX_BYTES,
  );
  const nextStart = params.start + page.length;
  const leftOut: LeftOut[] = [];

  if (nextStart < entries.length)
  {
    leftOut.push({
      kind: 'entries',
      count: entries.length - nextStart,
      nextStart: nextStart,
      hint: `Call the tool again with \`start\` ${nextStart} for the next ones. ${params.list.hint}`,
    });
  }

  if (page.some((entry) => entry['leftOutFields'] !== undefined))
  {
    leftOut.push({ kind: 'fields', names: [params.list.key], hint: params.wholeHint });
  }

  return { fields: { [params.list.key]: page }, leftOut: leftOut };
};

const buildResult = (params: { result: AnswerFields; plan: AnswerPlan; start: number; }): AnswerPart =>
{
  const page = params.plan.list === null
    ? { fields: {}, leftOut: [] }
    : buildPage({
      result: params.result,
      list: params.plan.list,
      wholeHint: params.plan.wholeHint,
      start: params.start,
    });
  const besideList = Object.fromEntries(
    Object.entries(params.result).filter(([key]) => key !== params.plan.list?.key),
  );
  const fitted = fitFields(besideList, params.plan.list === null ? RESULT_MAX_BYTES : BESIDE_LIST_MAX_BYTES);
  const leftOut = [...page.leftOut];

  if (fitted.leftOutNames.length > 0)
  {
    leftOut.push({ kind: 'fields', names: fitted.leftOutNames, hint: params.plan.wholeHint });
  }

  return {
    fields: { ...splitUntrusted(fitted.fields, params.plan.trustedKeys), ...page.fields },
    leftOut: leftOut,
  };
};

const isLongLine = (line: string): boolean =>
{
  return line.length > LINE_MAX_LENGTH;
};

const markCutText = (text: string, maxLength: number): string =>
{
  return text.length > maxLength ? `${cutText(text, maxLength)}…` : text;
};

const buildLines = (params: {
  kind: 'notices' | 'compiler-output';
  key: string;
  // All of them, and those the answer gives.
  lines: string[];
  shownLines: string[];
  wholeHint: string;
}): AnswerPart =>
{
  const longLineCount = params.shownLines.filter(isLongLine).length;
  const hiddenLineCount = params.lines.length - params.shownLines.length;
  const fields: AnswerFields = {};
  const leftOut: LeftOut[] = [];

  if (params.shownLines.length > 0)
  {
    fields[params.key] = params.shownLines.map((line) => markCutText(line, LINE_MAX_LENGTH));
  }

  if (hiddenLineCount > 0)
  {
    leftOut.push({ kind: params.kind, count: hiddenLineCount, hint: params.wholeHint });
  }

  if (longLineCount > 0)
  {
    leftOut.push({ kind: 'text', count: longLineCount, hint: params.wholeHint });
  }

  return { fields: fields, leftOut: leftOut };
};

// The answer of a call: a result, or an error of bell with its code and its fix. Everything a package can have written
// stands below a key `untrusted`, and leftOut says what a bound took and how to get it.
export const buildAnswer = (params: {
  plan: AnswerPlan;
  outcome: BellResult<AnswerFields>;
  // The index of the first entry of the page.
  start: number;
  notices: string[];
  // What the compiler wrote, which a reader needs for an error alone.
  compilerLines: string[];
  // When the oldest saved answer of a run offline was loaded, as an ISO date; null for a run that took none.
  asOf: string | null;
}): Answer =>
{
  const notices = buildLines({
    kind: 'notices',
    key: 'notices',
    lines: params.notices,
    shownLines: params.notices.slice(0, NOTICES_MAX_COUNT),
    wholeHint: params.plan.wholeHint,
  });
  const document: AnswerFields = {};

  if (params.asOf !== null)
  {
    document['asOf'] = params.asOf;
  }

  if (params.outcome.success)
  {
    const result = buildResult({ result: params.outcome.value, plan: params.plan, start: params.start });

    document['result'] = result.fields;
    document['leftOut'] = [...result.leftOut, ...notices.leftOut];

    if (params.notices.length > 0)
    {
      document['untrusted'] = notices.fields;
    }

    return { isError: false, document: document };
  }

  const compilerOutput = buildLines({
    kind: 'compiler-output',
    key: 'compilerOutput',
    lines: params.compilerLines,
    shownLines: params.compilerLines.slice(-COMPILER_LINES_MAX_COUNT),
    wholeHint: params.plan.wholeHint,
  });

  const { code, fix, message } = params.outcome.error;
  const messageLeftOut: LeftOut[] = message.length > MESSAGE_MAX_LENGTH
    ? [{ kind: 'text', count: 1, hint: params.plan.wholeHint }]
    : [];

  document['error'] = { code: code, fix: fix };
  document['leftOut'] = [...messageLeftOut, ...notices.leftOut, ...compilerOutput.leftOut];
  document['untrusted'] = {
    message: markCutText(message, MESSAGE_MAX_LENGTH),
    ...notices.fields,
    ...compilerOutput.fields,
  };

  return { isError: true, document: document };
};
