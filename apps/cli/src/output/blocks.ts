import { PROGRAM_NAME } from '../lib/program-name.ts';

// What a command shows, as data. A block says what a text is and never how it looks: the folder terminal alone knows the
// colors, the signs, and the indents, and draws one set of blocks for a person or as plain lines.

// done is finished, attention waits for the reader, broken failed, input is something to type, aside is a side matter,
// and content is everything else.
export type SpanRole = 'content' | 'aside' | 'input' | 'done' | 'attention' | 'broken';

type SpanWords = {
  role: SpanRole;
  text: string;
};

type SpanCommand = {
  role: 'command';
  // What follows the name of the program, such as `toolchain install`: the renderer writes the name the reader calls.
  words: string;
};

export type Span = SpanWords | SpanCommand;

// A bare text is content. A line break in it starts a line at the same indent.
export type RichText = string | Span[];

// A text with what belongs to it, each detail one step deeper than the text.
export type DetailedLine = {
  text: RichText;
  details: RichText[];
};

// done, attention, and broken as for a span; question waits for an answer, and verdict is a proof of the whole project.
export type StatusState = 'done' | 'attention' | 'broken' | 'question' | 'verdict';

export type StatusRow = {
  state: StatusState;
  // Without a period at its end.
  title: RichText;
  // Stands beside the title; the details of the rows of one block share a column.
  detail: RichText | null;
  // Right below the title.
  lines: DetailedLine[];
};

type BlockStatus = {
  kind: 'status';
  rows: StatusRow[];
  // Belongs to the last row, after a blank line for a person.
  body: Block[];
};

type BlockNote = {
  kind: 'note';
  lines: RichText[];
};

// A title with what belongs to it, such as the options in a help.
type BlockSection = {
  kind: 'section';
  title: string;
  body: Block[];
};

type BlockTable = {
  kind: 'table';
  // null for a table that needs no names for its columns.
  header: string[] | null;
  rows: RichText[][];
};

export type BarPart = {
  role: 'done' | 'attention' | 'broken' | 'aside';
  label: string;
  count: number;
};

type BlockBar = {
  kind: 'bar';
  parts: BarPart[];
  // One line for the whole bar; null lists each part with its count and its share.
  caption: RichText | null;
};

export type TreeNode = {
  text: RichText;
  children: TreeNode[];
};

type BlockTree = {
  kind: 'tree';
  roots: TreeNode[];
};

export type NextStep = {
  // What follows the name of the program.
  command: string;
  text: string | null;
};

// The commands that clearly follow, for a person alone.
type BlockNext = {
  kind: 'next';
  steps: NextStep[];
};

// A text another program reads, such as a completion script, written byte for byte, its last line break included. Only
// the screen of a person gets it without its control characters.
type BlockVerbatim = {
  kind: 'verbatim';
  text: string;
};

// A text of several lines that somebody else wrote, such as the details of an advisory. Each line keeps its indent, and
// no part of one starts further left than bell put the block.
type BlockQuote = {
  kind: 'quote';
  text: string;
};

export type Block =
  | BlockStatus
  | BlockNote
  | BlockSection
  | BlockTable
  | BlockBar
  | BlockTree
  | BlockNext
  | BlockVerbatim
  | BlockQuote;

export type Fact = [label: string, text: string];

export type OutputForm = 'person' | 'plain';

// Who reads the output.
export type OutputReader = {
  form: OutputForm;
  // Whether --verbose asks for each name where a count would do, and for each known fact of an open goal whole.
  isVerbose: boolean;
  // The platform bell runs on, as process.platform names it.
  platform: string;
};

// Whether to show a detail that only a person without --verbose goes without.
export const shouldShowDetail = (reader: OutputReader): boolean =>
{
  return reader.form === 'plain' || reader.isVerbose;
};

const toDetailedLine = (line: RichText | DetailedLine): DetailedLine =>
{
  return typeof line === 'string' || Array.isArray(line) ? { text: line, details: [] } : line;
};

export const buildStatusRow = (
  row: Pick<StatusRow, 'state' | 'title'> & Partial<Pick<StatusRow, 'detail'>> & {
    lines?: (RichText | DetailedLine)[];
  },
): StatusRow =>
{
  return {
    state: row.state,
    title: row.title,
    detail: row.detail ?? null,
    lines: (row.lines ?? []).map(toDetailedLine),
  };
};

// A status of one row.
export const buildStatus = (
  status: Parameters<typeof buildStatusRow>[0] & { body?: Block[]; },
): Block =>
{
  return { kind: 'status', rows: [buildStatusRow(status)], body: status.body ?? [] };
};

// The parts stand in the order of the keys of the table, and one that counts nothing is left out.
export const listBarParts = <TState extends string>(
  looks: Record<TState, Pick<BarPart, 'role' | 'label'>>,
  countState: (state: TState) => number,
): BarPart[] =>
{
  // Object.keys answers the keys of the literal each caller passes, whose type is TState.
  const states = Object.keys(looks) as TState[];

  return states.map((state): BarPart =>
  {
    return { role: looks[state].role, label: looks[state].label, count: countState(state) };
  }).filter((part) => part.count > 0);
};

export const buildNote = (...lines: RichText[]): Block =>
{
  return { kind: 'note', lines: lines };
};

export const buildAside = (text: string): Span[] =>
{
  return [{ role: 'aside', text: text }];
};

// Each text stands behind a label of bell, so one of a stranger passes for no other row.
export const buildFactTable = (facts: Fact[]): Block =>
{
  return {
    kind: 'table',
    header: null,
    rows: facts.map(([label, text]): RichText[] => [buildAside(label), text]),
  };
};

export const buildNext = (...steps: NextStep[]): Block =>
{
  return { kind: 'next', steps: steps };
};

export const PROGRAM_CALL_START = `${PROGRAM_NAME} `;

// The command of a step: a whole call of bell without the name of the program, which the reader sees in front of it.
export const toStepCommand = (call: string): string =>
{
  if (!call.startsWith(PROGRAM_CALL_START))
  {
    throw new Error(`A step names a call of ${PROGRAM_NAME}, but this one is not: ${call}`);
  }

  return call.slice(PROGRAM_CALL_START.length);
};

// The spans of a sentence that holds what to type in backticks, as an error and a notice do. A command of bell becomes a
// span of its own, so it reads under the name the reader calls bell by.
export const parseProse = (text: string): Span[] =>
{
  return text.split('`').flatMap((part, index, parts): Span[] =>
  {
    // An opening backtick without its closing one is a character like any other.
    const isQuoted = index % 2 === 1 && index < parts.length - 1;

    if (!isQuoted)
    {
      const isUnclosed = index % 2 === 1;
      const words = isUnclosed ? `\`${part}` : part;

      return words === '' ? [] : [{ role: 'content', text: words }];
    }

    return part.startsWith(PROGRAM_CALL_START)
      ? [{ role: 'command', words: toStepCommand(part) }]
      : [{ role: 'input', text: part }];
  });
};

// Such a sentence as a side matter, whose commands still stand out.
export const parseAsideProse = (text: string): Span[] =>
{
  return parseProse(text).map((span) =>
  {
    return span.role === 'content' ? { role: 'aside', text: span.text } : span;
  });
};
