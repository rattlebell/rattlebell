import { joinNeighbors } from '../../lib/join-neighbors.ts';

// The text of a paragraph or a heading. A stranger wrote it, so no search reads a part of it again for each mark: every
// pair of marks is found in one pass before the text is read.

type DocCommentSpanText = {
  kind: 'text';
  // Its line breaks are those of the comment.
  text: string;
};

type DocCommentSpanCode = {
  kind: 'code';
  text: string;
};

// Where a link of a stranger leads, or an address that stands in the text. No form makes it a link.
type DocCommentSpanAddress = {
  kind: 'address';
  text: string;
};

type DocCommentSpanStrong = {
  kind: 'strong';
  spans: DocCommentSpan[];
};

type DocCommentSpanEmphasis = {
  kind: 'emphasis';
  spans: DocCommentSpan[];
};

export type DocCommentSpan =
  | DocCommentSpanText
  | DocCommentSpanCode
  | DocCommentSpanAddress
  | DocCommentSpanStrong
  | DocCommentSpanEmphasis;

// How often the character at the index stands there in a row.
export const countRun = (text: string, index: number): number =>
{
  const character = text.charAt(index);
  let end = index;

  while (character !== '' && text.charAt(end) === character)
  {
    end += 1;
  }

  return end - index;
};

const punctuationExpression = /[!-/:-@[-`{-~]/u;
const escapeExpression = new RegExp(`\\\\(?<character>${punctuationExpression.source})`, 'gu');

const isEscape = (text: string, index: number): boolean =>
{
  return text.charAt(index) === '\\' && punctuationExpression.test(text.charAt(index + 1));
};

const findFrom = (text: string, expression: RegExp, position: number): RegExpExecArray | null =>
{
  expression.lastIndex = position;

  return expression.exec(text);
};

const addressStartExpression = /(?:https?|ftp):\/\/|mailto:|www\./iuy;
const addressExpression = new RegExp(
  `(?<![\\p{L}\\p{N}])(?<start>${addressStartExpression.source})[^\\s<>[\\]|\`"]+`,
  'giu',
);
const addressEndMarks = ['?', '!', '.', ',', ':', ';', '*', '_', '~', "'", '\\'];

// Without the punctuation of the sentence around it.
const trimAddress = (address: string): string =>
{
  let end = address.length;
  let unopenedCount = address.split(')').length - address.split('(').length;

  while (end > 0)
  {
    const last = address.charAt(end - 1);

    if (last === ')' && unopenedCount > 0)
    {
      unopenedCount -= 1;
    }
    else if (!addressEndMarks.includes(last))
    {
      break;
    }

    end -= 1;
  }

  return address.slice(0, end);
};

type FoundAddress = {
  start: number;
  text: string;
};

const findAddress = (text: string, position: number): FoundAddress | null =>
{
  let match = findFrom(text, addressExpression, position);

  while (match !== null)
  {
    const address = trimAddress(match[0]);

    if (address.length > (match.groups?.['start'] ?? '').length)
    {
      return { start: match.index, text: address };
    }

    match = findFrom(text, addressExpression, match.index + match[0].length);
  }

  return null;
};

type CodeSpan = {
  end: number;
  text: string;
};

// A code span ends at the next run of as many backticks. The runs of each length are read from left to right once.
const buildCodeSpanFinder = (text: string): (start: number, length: number) => CodeSpan | null =>
{
  const runStartsByLength = new Map<number, { starts: number[]; next: number; }>();

  for (let index = text.indexOf('`'); index !== -1;)
  {
    const length = countRun(text, index);
    const runs = runStartsByLength.get(length) ?? { starts: [], next: 0 };

    runs.starts.push(index);
    runStartsByLength.set(length, runs);
    index = text.indexOf('`', index + length);
  }

  return (start, length) =>
  {
    const runs = runStartsByLength.get(length);

    while (runs !== undefined && (runs.starts[runs.next] ?? Infinity) <= start)
    {
      runs.next += 1;
    }

    const closingStart = runs?.starts[runs.next];

    if (closingStart === undefined)
    {
      return null;
    }

    const content = text.slice(start + length, closingStart).replaceAll('\n', ' ');
    // A blank at both ends keeps a backtick of the code apart from the marks.
    const isPadded = content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '';

    return { end: closingStart + length, text: isPadded ? content.slice(1, -1) : content };
  };
};

const tagStartExpression = /[A-Za-z/!?]/u;

// Where a tag of HTML ends, or the type arguments of a name such as Vec<T>, whose characters all stay; null for another
// `<`. It remembers the next brackets, since most of a text can stand before one.
const buildTagEndFinder = (text: string): (start: number) => number | null =>
{
  let nextOpening = -1;
  let nextClosing = -1;

  const findNext = (bracket: string, position: number): number =>
  {
    const index = text.indexOf(bracket, position);

    return index === -1 ? Infinity : index;
  };

  return (start) =>
  {
    nextOpening = nextOpening > start ? nextOpening : findNext('<', start + 1);
    nextClosing = nextClosing > start ? nextClosing : findNext('>', start + 1);

    addressStartExpression.lastIndex = start + 1;

    return tagStartExpression.test(text.charAt(start + 1)) && nextClosing < nextOpening
        && !addressStartExpression.test(text)
      ? nextClosing + 1
      : null;
  };
};

type Link = {
  // Of its `]`.
  textEnd: number;
  end: number;
  address: string;
};

// Nested parentheses share their characters, so this bound keeps the time linear.
const LINK_TARGET_MAX_LENGTH = 2048;

const linkTargetExpression =
  /^(?:<(?<enclosed>[^<>[\]\n]+)>|(?<plain>[^\s<[\]][^\s[\]]*))(?:\s+(?:"[^"[\]]*"|'[^'[\]]*'|\([^()[\]]*\)))?$/u;

const parseLinkAddress = (target: string): string | null =>
{
  const groups = target.length > LINK_TARGET_MAX_LENGTH ? undefined : linkTargetExpression.exec(target.trim())?.groups;
  const address = groups?.['enclosed'] ?? groups?.['plain'] ?? null;

  return address === null ? null : address.replaceAll(escapeExpression, '$<character>');
};

// What a mark at an index of the text begins.
type TextMarks = {
  codeSpans: Map<number, CodeSpan>;
  tagEnds: Map<number, number>;
  // By the index of its `[`.
  links: Map<number, Link>;
};

const pairedMarkExpression = /[\\`<[\]()]/gu;

const indexTextMarks = (text: string): TextMarks =>
{
  const findCodeSpan = buildCodeSpanFinder(text);
  const findTagEnd = buildTagEndFinder(text);
  const codeSpans = new Map<number, CodeSpan>();
  const tagEnds = new Map<number, number>();
  const openBrackets: number[] = [];
  const openParentheses: number[] = [];
  const bracketEnds = new Map<number, number>();
  const parenthesisEnds = new Map<number, number>();
  let match = findFrom(text, pairedMarkExpression, 0);

  while (match !== null)
  {
    const index = match.index;
    let end = index + 1;

    switch (match[0])
    {
      case '\\':
        end = isEscape(text, index) ? index + 2 : end;
        break;
      case '`':
      {
        const length = countRun(text, index);
        const codeSpan = findCodeSpan(index, length);

        end = codeSpan?.end ?? index + length;

        if (codeSpan !== null)
        {
          codeSpans.set(index, codeSpan);
        }

        break;
      }
      case '<':
      {
        const tagEnd = findTagEnd(index);

        end = tagEnd ?? end;

        if (tagEnd !== null)
        {
          tagEnds.set(index, tagEnd);
        }

        break;
      }
      case '[':
        openBrackets.push(index);
        break;
      case '(':
        openParentheses.push(index);
        break;
      case ']':
        bracketEnds.set(openBrackets.pop() ?? -1, index);
        break;
      case ')':
        parenthesisEnds.set(openParentheses.pop() ?? -1, index);
        break;
    }

    match = findFrom(text, pairedMarkExpression, end);
  }

  const links = new Map<number, Link>();

  for (const [start, textEnd] of bracketEnds)
  {
    const targetEnd = text.charAt(textEnd + 1) === '(' ? parenthesisEnds.get(textEnd + 1) : undefined;
    const address = start === -1 || targetEnd === undefined
      ? null
      : parseLinkAddress(text.slice(textEnd + 2, targetEnd));

    if (targetEnd !== undefined && address !== null)
    {
      links.set(start, { textEnd: textEnd, end: targetEnd + 1, address: address });
    }
  }

  return { codeSpans: codeSpans, tagEnds: tagEnds, links: links };
};

type EmphasisPair = {
  kind: 'strong' | 'emphasis';
  // Its characters on either side.
  marks: string;
};

// A run of `*` or `_`.
type EmphasisRun = {
  character: string;
  length: number;
  canOpen: boolean;
  canClose: boolean;
  // How many of its characters belong to no pair.
  restLength: number;
  // Both from the innermost pair on.
  opens: EmphasisPair[];
  closes: EmphasisPair[];
};

type SpanToken =
  | { kind: 'span'; span: DocCommentSpan; }
  | { kind: 'run'; run: EmphasisRun; };

export const blankExpression = /^\s?$/u;
const signExpression = /[\p{P}\p{S}]/u;
const separatorExpression = new RegExp(`${blankExpression.source}|${signExpression.source}`, 'u');

// Whether a mark between the two characters opens or closes emphasis toward the inner one, as CommonMark decides it.
export const isFlanking = (params: {
  inner: string;
  outer: string;
  // What counts as a blank or as punctuation on the outer side.
  separatorExpression: RegExp;
}): boolean =>
{
  return !blankExpression.test(params.inner)
    && (!signExpression.test(params.inner) || params.separatorExpression.test(params.outer));
};

const buildEmphasisRun = (text: string, index: number): EmphasisRun =>
{
  const character = text.charAt(index);
  const length = countRun(text, index);
  const before = text.charAt(index - 1);
  const after = text.charAt(index + length);
  const startsWord = isFlanking({ inner: after, outer: before, separatorExpression: separatorExpression });
  const endsWord = isFlanking({ inner: before, outer: after, separatorExpression: separatorExpression });
  // An underscore within a name such as greeting_volume marks nothing.
  const isWithinName = character === '_' && startsWord && endsWord;

  return {
    character: character,
    length: length,
    canOpen: startsWord && (!isWithinName || signExpression.test(before)),
    canClose: endsWord && (!isWithinName || signExpression.test(after)),
    restLength: length,
    opens: [],
    closes: [],
  };
};

const markExpression = /[\\`<[\]!*_]/gu;

const splitSpanTokens = (text: string): SpanToken[] =>
{
  const marks = indexTextMarks(text);
  const linksByTextEnd = new Map([...marks.links.values()].map((link) => [link.textEnd, link]));
  const tokens: SpanToken[] = [];
  const findMarkIndex = (from: number): number =>
  {
    return findFrom(text, markExpression, from)?.index ?? text.length;
  };
  let markIndex = findMarkIndex(0);
  let address = findAddress(text, 0);
  let position = 0;

  const pushText = (pushedText: string): void =>
  {
    tokens.push({ kind: 'span', span: { kind: 'text', text: pushedText } });
  };

  const pushAddress = (addressText: string): void =>
  {
    tokens.push({ kind: 'span', span: { kind: 'address', text: addressText } });
  };

  // Characters that stay what they are, in which an address still is one.
  const pushVerbatim = (verbatimText: string): void =>
  {
    let verbatimPosition = 0;

    for (
      let found = findAddress(verbatimText, 0);
      found !== null;
      found = findAddress(verbatimText, verbatimPosition)
    )
    {
      pushText(verbatimText.slice(verbatimPosition, found.start));
      pushAddress(found.text);
      verbatimPosition = found.start + found.text.length;
    }

    pushText(verbatimText.slice(verbatimPosition));
  };

  // Gives the position behind the mark and all it begins.
  const takeMark = (index: number): number =>
  {
    switch (text.charAt(index))
    {
      case '\\':
        pushText(isEscape(text, index) ? text.charAt(index + 1) : '\\');

        return index + (isEscape(text, index) ? 2 : 1);
      case '`':
      {
        const codeSpan = marks.codeSpans.get(index);
        const runEnd = index + countRun(text, index);

        tokens.push({
          kind: 'span',
          span: codeSpan === undefined
            ? { kind: 'text', text: text.slice(index, runEnd) }
            : { kind: 'code', text: codeSpan.text },
        });

        return codeSpan?.end ?? runEnd;
      }
      case '<':
      {
        const end = marks.tagEnds.get(index) ?? index + 1;

        pushVerbatim(text.slice(index, end));

        return end;
      }
      case '!':
      {
        const end = marks.links.get(index + 1)?.end ?? index + 1;

        pushVerbatim(text.slice(index, end));

        return end;
      }
      case '[':
        pushText(marks.links.has(index) ? '' : '[');

        return index + 1;
      case ']':
      {
        const link = linksByTextEnd.get(index);

        if (link === undefined)
        {
          pushText(']');

          return index + 1;
        }

        pushText(' (');
        pushAddress(link.address);
        pushText(')');

        return link.end;
      }
      default:
      {
        const run = buildEmphasisRun(text, index);

        tokens.push({ kind: 'run', run: run });

        return index + run.length;
      }
    }
  };

  while (position < text.length)
  {
    // Both searches can read to the end, so neither runs again before the text it found is behind.
    if (markIndex < position)
    {
      markIndex = findMarkIndex(position);
    }

    if (address !== null && address.start < position)
    {
      address = findAddress(text, position);
    }

    if (address !== null && address.start < markIndex)
    {
      pushText(text.slice(position, address.start));
      pushAddress(address.text);
      position = address.start + address.text.length;
    }
    else
    {
      pushText(text.slice(position, markIndex));
      position = markIndex === text.length ? markIndex : takeMark(markIndex);
    }
  }

  return tokens;
};

const canPair = (opening: EmphasisRun, closing: EmphasisRun): boolean =>
{
  // The rule of CommonMark that reads *a**b* as one emphasis.
  const isAmbiguous = (opening.canClose || closing.canOpen)
    && (opening.length + closing.length) % 3 === 0
    && opening.length % 3 !== 0;

  return opening.character === closing.character && !isAmbiguous;
};

// Finds the pairs of the runs, as CommonMark does: each closing run takes the nearest opening one, and what stands open
// between them marks nothing.
const pairEmphasisRuns = (runs: EmphasisRun[]): void =>
{
  const openRuns: EmphasisRun[] = [];
  // How many of the open runs, from the first on, are known to open nothing for a closing run of the same kind.
  const searchedCounts = new Map<string, number>();

  const truncateOpenRuns = (count: number): void =>
  {
    openRuns.length = count;

    for (const [kind, searchedCount] of searchedCounts)
    {
      searchedCounts.set(kind, Math.min(searchedCount, count));
    }
  };

  for (const run of runs)
  {
    const kind = `${run.character}${run.length % 3}${run.canOpen}`;

    while (run.canClose && run.restLength > 0)
    {
      const searchedCount = searchedCounts.get(kind) ?? 0;
      let openIndex = openRuns.length - 1;
      let openRun = openRuns[openIndex];

      while (openIndex >= searchedCount && openRun !== undefined && !canPair(openRun, run))
      {
        openIndex -= 1;
        openRun = openRuns[openIndex];
      }

      if (openIndex < searchedCount || openRun === undefined)
      {
        searchedCounts.set(kind, openRuns.length);
        break;
      }

      const isStrong = openRun.restLength >= 2 && run.restLength >= 2;
      const pair: EmphasisPair = {
        kind: isStrong ? 'strong' : 'emphasis',
        marks: run.character.repeat(isStrong ? 2 : 1),
      };

      openRun.opens.push(pair);
      openRun.restLength -= pair.marks.length;
      run.closes.push(pair);
      run.restLength -= pair.marks.length;
      truncateOpenRuns(openRun.restLength === 0 ? openIndex : openIndex + 1);
    }

    if (run.canOpen && run.restLength > 0)
    {
      openRuns.push(run);
    }
  }
};

// Emphasis below that much other stays the characters it is, so a form that draws the tree calls itself no more often.
const EMPHASIS_DEPTH_MAX = 8;

type OpenSpan = {
  // null for the text itself.
  pair: EmphasisPair | null;
  spans: DocCommentSpan[];
};

const joinTextSpans = (spans: DocCommentSpan[]): DocCommentSpan[] =>
{
  return joinNeighbors(spans.filter((span) => span.kind !== 'text' || span.text !== ''), (last, next) =>
  {
    return last.kind === 'text' && next.kind === 'text' ? { kind: 'text', text: `${last.text}${next.text}` } : null;
  });
};

const buildSpanTree = (tokens: SpanToken[]): DocCommentSpan[] =>
{
  const root: OpenSpan = { pair: null, spans: [] };
  const openSpans: OpenSpan[] = [];

  const append = (span: DocCommentSpan): void =>
  {
    (openSpans.at(-1) ?? root).spans.push(span);
  };

  const closePair = (pair: EmphasisPair): void =>
  {
    const innermost = openSpans.at(-1);

    if (innermost?.pair !== pair)
    {
      append({ kind: 'text', text: pair.marks });

      return;
    }

    openSpans.pop();
    append({ kind: pair.kind, spans: joinTextSpans(innermost.spans) });
  };

  const openPair = (pair: EmphasisPair): void =>
  {
    if (openSpans.length < EMPHASIS_DEPTH_MAX)
    {
      openSpans.push({ pair: pair, spans: [] });
    }
    else
    {
      append({ kind: 'text', text: pair.marks });
    }
  };

  for (const token of tokens)
  {
    switch (token.kind)
    {
      case 'span':
        append(token.span);
        break;
      case 'run':
        token.run.closes.forEach(closePair);
        append({ kind: 'text', text: token.run.character.repeat(token.run.restLength) });
        token.run.opens.toReversed().forEach(openPair);
        break;
    }
  }

  return joinTextSpans(root.spans);
};

export const parseDocCommentSpans = (text: string): DocCommentSpan[] =>
{
  const tokens = splitSpanTokens(text);

  pairEmphasisRuns(tokens.flatMap((token) => token.kind === 'run' ? [token.run] : []));

  return buildSpanTree(tokens);
};
