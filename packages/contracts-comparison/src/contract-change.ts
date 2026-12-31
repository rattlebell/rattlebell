import type { SourcePlace } from '@rattlebell/contract/checks';
import type { BuiltContractsDocument } from '@rattlebell/contract/contracts-document';

// What changed in the contracts of a package from one version to another, by their texts alone. Whether a new text
// implies the old one is a proof nobody made, so such a change is unknown.

// The one that asks for the most care first. breaking: a caller no longer builds. weaker: it can rely on less than
// before, or has more to show. unknown: the texts do not tell. note: it can rely on as much, or has less to show. added:
// it can rely on more.
export const contractChangeTiers = ['breaking', 'weaker', 'unknown', 'note', 'added'] as const;

export type ContractChangeTier = (typeof contractChangeTiers)[number];

// The steps of each promise, the weakest first.
export const promiseSteps = {
  // total: it always ends, and never panics either.
  termination: ['unpromised', 'panic-free', 'total'],
  // unconfined: it may do any IO. confined: its clauses say which. no-io: it makes no system call.
  io: ['unconfined', 'confined', 'no-io'],
  // assumed: a proof takes the contract on trust.
  body: ['assumed', 'checked'],
} as const;

type PromiseSteps = typeof promiseSteps;

export type PromiseName = keyof PromiseSteps;

export type PromiseStep<TPromise extends PromiseName> = PromiseSteps[TPromise][number];

export type PromiseChange = {
  [TPromise in PromiseName]: {
    kind: 'promise-changed';
    promise: TPromise;
    before: PromiseStep<TPromise>;
    after: PromiseStep<TPromise>;
  };
}[PromiseName];

// What a function is made of beside its promises. A bound is what the compiler assumes of a parameter, wherever it is
// written.
export type FunctionPartKind = 'signature' | 'bound' | 'clause';

export type TypePartKind = 'form' | 'generics' | 'model' | 'private-fields' | 'field' | 'variant' | 'invariant';

export type PartKind = FunctionPartKind | TypePartKind;

export type ChangedPart<TPartKind extends PartKind> = {
  kind: TPartKind;
  // Of a clause, its keyword as the source writes it, with the name of the clause where it has one. null for a part
  // without a name.
  name: string | null;
};

type PartChangeAdded<TPartKind extends PartKind> = {
  kind: 'part-added';
  part: ChangedPart<TPartKind>;
  // null for a part whose kind says it all, such as private fields.
  after: string | null;
};

type PartChangeRemoved<TPartKind extends PartKind> = {
  kind: 'part-removed';
  part: ChangedPart<TPartKind>;
  before: string | null;
};

type PartChangeChanged<TPartKind extends PartKind> = {
  kind: 'part-changed';
  part: ChangedPart<TPartKind>;
  // written: the source says something else. resolved: it says the same, and a name in it stands for another type.
  reading: 'written' | 'resolved';
  before: string;
  after: string;
};

export type PartChange<TPartKind extends PartKind> =
  | PartChangeAdded<TPartKind>
  | PartChangeRemoved<TPartKind>
  | PartChangeChanged<TPartKind>;

export type GenericRename = {
  before: string;
  after: string;
};

export type SubjectChangeGenericsRenamed = {
  kind: 'generics-renamed';
  // As the earlier version writes it, which differs from the later one where an impl names the parameter.
  pathBefore: string;
  renames: GenericRename[];
};

export type SubjectChangeRemoved = {
  kind: 'removed';
};

type SubjectChange<TPartKind extends PartKind> =
  | SubjectChangeRemoved
  | SubjectChangeGenericsRenamed
  | PartChange<TPartKind>;

export type FunctionChangeDetail =
  // In a known trait, one that both versions have, whoever implements the trait lacks the new function.
  | { kind: 'added'; isInKnownTrait: boolean; }
  | SubjectChange<FunctionPartKind>
  | PromiseChange
  // The contract of one of the two did not read whole, so its clauses are not compared.
  | { kind: 'contract-unread'; };

export type TypeChangeDetail = { kind: 'added'; } | SubjectChange<TypePartKind>;

// A change before the function or the type it belongs to is named.
export type JudgedChange<TDetail> = {
  tier: ContractChangeTier;
  detail: TDetail;
  // Two compilers read the versions, and no text of the source shows this change.
  canStemFromCompilers: boolean;
};

export type ContractChangeOf<TSubject extends string, TDetail> = JudgedChange<TDetail> & {
  subject: TSubject;
  // Of the later version, and of the earlier one for what is gone.
  path: string;
  // Of the declaration in each version. One side is null for an addition or a removal.
  beforePlace: SourcePlace | null;
  afterPlace: SourcePlace | null;
};

export type ContractChange =
  | ContractChangeOf<'function', FunctionChangeDetail>
  | ContractChangeOf<'type', TypeChangeDetail>;

// What the comparison reads of a document, which one that bell built and one the registry serves both hold.
export type ComparedContracts = Pick<BuiltContractsDocument, 'compiler' | 'functions' | 'types'>;

export type ContractsComparison = {
  // By tier, in the order of contractChangeTiers. Within a tier in the order of the later version, and what is gone last.
  changes: ContractChange[];
  // Of those both versions have.
  unchangedFunctionCount: number;
  unchangedTypeCount: number;
};

// Whether a change of the tier may take something from a caller. An unknown one may, since nothing tells that it does
// not.
const weakeningTiers: Record<ContractChangeTier, boolean> = {
  breaking: true,
  weaker: true,
  unknown: true,
  note: false,
  added: false,
};

export const isWeakeningTier = (tier: ContractChangeTier): boolean =>
{
  return weakeningTiers[tier];
};

// null without a change.
export const getWorstTier = ({ changes }: Pick<ContractsComparison, 'changes'>): ContractChangeTier | null =>
{
  return changes[0]?.tier ?? null;
};

// In the order of the comparison, so what breaks callers stands first.
export const listWeakeningChanges = ({ changes }: Pick<ContractsComparison, 'changes'>): ContractChange[] =>
{
  return changes.filter((change) => isWeakeningTier(change.tier));
};
