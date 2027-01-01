import type { CompilerIdentity } from '@rattlebell/contract/compilers';

import { formatCompilerText, isSameCompiler } from '@rattlebell/contract/compilers';

import type {
  ChangedPart,
  ContractChange,
  ContractChangeTier,
  PartKind,
  PromiseName,
  PromiseStep,
} from './contract-change.ts';

// The words of a comparison, for every program that shows one. A text of a package stands in them as the change holds
// it, so a reader that needs a stricter form, such as a terminal, cleans it.

type TierText = {
  title: string;
  note: string | null;
};

export const contractChangeTierTexts: Record<ContractChangeTier, TierText> = {
  breaking: {
    title: 'Breaks callers',
    note: 'What only moved to another path shows as gone, and as new at that path',
  },
  weaker: { title: 'Promises less, or asks for more', note: null },
  unknown: {
    title: 'Unknown',
    note: 'The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what it had',
  },
  note: { title: 'Promises as much, or asks for less', note: null },
  added: { title: 'New, or promises more', note: null },
};

const partTexts: Record<PartKind, string> = {
  'signature': 'signature',
  'bound': 'bound',
  'clause': 'clause',
  'form': 'form',
  'generics': 'parameters',
  'model': 'model',
  'private-fields': 'private fields',
  'field': 'field',
  'variant': 'variant',
  'invariant': 'invariant',
};

const promiseTexts: Record<PromiseName, string> = {
  termination: 'promise on ending and panicking',
  io: 'IO it may do',
  body: 'ground of its contract',
};

const promiseStepTexts: Record<PromiseStep<PromiseName>, string> = {
  'unpromised': 'no promise to end or not to panic',
  'panic-free': 'never panics, and may not end',
  'total': 'always ends and never panics',
  'unconfined': 'any IO',
  'confined': 'only the IO its clauses state',
  'no-io': 'no system call',
  'assumed': 'taken on trust, since its body is of another language',
  'checked': 'a proof has to show it',
};

const formatPart = (part: ChangedPart<PartKind>): string =>
{
  return part.name === null ? partTexts[part.kind] : `${partTexts[part.kind]} ${part.name}`;
};

type ChangeDetailText = {
  // Without the function or the type it is about, which the change names.
  text: string;
  // What the earlier version says, and what the later one says; null where the change has no such text. Of renamed
  // parameters, before is the earlier path alone, where the names changed it.
  before: string | null;
  after: string | null;
};

const describeDetail = (change: ContractChange): ChangeDetailText =>
{
  const { detail } = change;

  switch (detail.kind)
  {
    case 'added':
      return {
        text: 'isInKnownTrait' in detail && detail.isInKnownTrait
          ? 'new in its trait, so whoever implements the trait may have to write it'
          : 'new',
        before: null,
        after: null,
      };
    case 'removed':
      return {
        text: change.subject === 'function' ? 'gone' : 'no signature names it any more',
        before: null,
        after: null,
      };
    case 'generics-renamed':
    {
      const renameTexts = detail.renames.map((rename) => `${rename.before} to ${rename.after}`);

      return {
        text: `renames its parameters, ${renameTexts.join(', ')}`,
        before: detail.pathBefore === change.path ? null : detail.pathBefore,
        after: null,
      };
    }
    case 'part-added':
      return { text: `new ${formatPart(detail.part)}`, before: null, after: detail.after };
    case 'part-removed':
      return { text: `${formatPart(detail.part)} gone`, before: detail.before, after: null };
    case 'part-changed':
    {
      const partText = formatPart(detail.part);

      return {
        text: detail.reading === 'written'
          ? `${partText} changed`
          : `${partText} reads the same, and stands for something else`,
        before: detail.before,
        after: detail.after,
      };
    }
    case 'promise-changed':
      return {
        text: `${promiseTexts[detail.promise]} changed`,
        before: promiseStepTexts[detail.before],
        after: promiseStepTexts[detail.after],
      };
    case 'contract-unread':
      return {
        text: 'part of its contract could not be read, so its clauses are not compared',
        before: null,
        after: null,
      };
  }
};

export type ContractChangeText = ChangeDetailText & {
  // Goes on from the text; null where the source shows the change.
  compilerCause: string | null;
};

export const describeContractChange = (change: ContractChange): ContractChangeText =>
{
  return {
    ...describeDetail(change),
    compilerCause: change.canStemFromCompilers ? 'perhaps because another compiler read it' : null,
  };
};

// null where one compiler read both versions.
export const describeComparedCompilers = (before: CompilerIdentity, after: CompilerIdentity): string | null =>
{
  return isSameCompiler(before, after)
    ? null
    : `Read by ${formatCompilerText(before)} before, and by ${formatCompilerText(after)} now`;
};

// The two versions as a sentence names them, such as `@acme/http 1.1.0` or `The project`.
export type ComparedSides = {
  before: string;
  after: string;
};

export const formatComparisonHeadline = (worstTier: ContractChangeTier | null, sides: ComparedSides): string =>
{
  switch (worstTier)
  {
    case 'breaking':
      return `${sides.after} breaks callers of ${sides.before}`;
    case 'weaker':
      return `${sides.after} promises less than ${sides.before}, or asks for more`;
    case 'unknown':
      return `${sides.after} changes contracts of ${sides.before}, and their texts do not tell what a caller loses`;
    case 'note':
    case 'added':
      return `${sides.after} weakens no contract of ${sides.before}`;
    case null:
      return `${sides.after} changes no contract of ${sides.before}`;
  }
};

// What a comparison proves, and what it leaves out.
export const comparisonLimitTexts = {
  proof: 'This compares texts and proves nothing: whether a new clause implies the old one stays unknown',
  coverage:
    'Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and the definitions a clause names',
};
