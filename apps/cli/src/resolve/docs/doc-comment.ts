type DocCommentSpanText = {
  kind: 'text';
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

type DocCommentBlockParagraph = {
  kind: 'paragraph';
  spans: DocCommentSpan[];
};

type DocCommentBlockHeading = {
  kind: 'heading';
  spans: DocCommentSpan[];
};

type DocCommentBlockList = {
  kind: 'list';
  // The number of the first item; null for a list without numbers.
  firstNumber: number | null;
  items: DocCommentBlock[][];
};

type DocCommentBlockCode = {
  kind: 'code-block';
  // Without a line break at its end.
  text: string;
};

export type DocCommentBlock =
  | DocCommentBlockParagraph
  | DocCommentBlockHeading
  | DocCommentBlockList
  | DocCommentBlockCode;

// Reads the small part of Markdown a documentation comment may use. Everything else, HTML included, stays the
// characters it is.
export const parseDocComment = (text: string): DocCommentBlock[] =>
{
  throw new Error(`Nothing reads a comment of ${text.length} characters yet.`);
};
