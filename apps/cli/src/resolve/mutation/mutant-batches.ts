import type { BellError } from '@rattlebell/contract/errors';
import type { MutantOutcome, MutationKind } from '@rattlebell/contract/mutate-command';
import type { PackageName } from '@rattlebell/contract/names';
import type { SourceFile } from '@rattlebell/proof-system/package/sources';
import type { BuildOutcome, ProofFinding, ProofOutcome } from '@rattlebell/proof-system/proof-system';

import { canShareSubject, findFindingSubject, isSubjectOf } from '@rattlebell/proof-system/proof-names';

import type { Mutant, SettledMutant } from './mutant.ts';

import { formatCount } from '../../lib/format-count.ts';
import { formatProofAnswerClause } from '../answer-text.ts';
import { isEveryPackageAccepted, isTimedOutPackage } from '../package-answers.ts';
import { areOverlapping } from './mutants.ts';

// Mutants that one build and one proof judge together.
export type MutantBatch = [Mutant, ...Mutant[]];

export type BatchJudgement = {
  settled: SettledMutant[];
  // What is left to try, each a batch of its own.
  open: MutantBatch[];
};

// Whether the changed function still calls whatever it called. An operator on a type of the project is a call too.
const keepsEveryCall: Record<MutationKind, boolean> = {
  comparison: false,
  arithmetic: false,
  constant: true,
  condition: true,
  statement: false,
  result: false,
};

// Const functions cannot share a batch. A finding under a shared proof name can be about either function,
// whatever edit we try next.
const blocksProofName = (member: Mutant, proofName: string): boolean =>
{
  return member.mutatedFunction.isConst || canShareSubject(member.mutatedFunction.proofName, proofName);
};

const conflictsWithEdit = (left: Mutant, right: Mutant): boolean =>
{
  return (left.place.path === right.place.path && areOverlapping(left.range, right.range))
    // The two may call each other, and a lost call can end the recursion the size proof of the other one speaks of.
    || (left.mutatedFunction.hasSizeProof && right.mutatedFunction.hasSizeProof
      && !(keepsEveryCall[left.kind] && keepsEveryCall[right.kind]));
};

// Each mutant joins the first batch without a conflict, so the batches keep the order of the mutants.
export const buildBatches = (mutants: Mutant[]): MutantBatch[] =>
{
  const batches: MutantBatch[] = [];
  const firstByName = new Map<string, number>();

  for (const mutant of mutants)
  {
    const { isConst, proofName } = mutant.mutatedFunction;

    // The proof of other code may need the value of a const fn.
    if (isConst)
    {
      batches.push([mutant]);
      continue;
    }

    let first = firstByName.get(proofName) ?? 0;
    let index = first;

    while (index < batches.length)
    {
      const conflict = batches[index]?.find((member) =>
        blocksProofName(member, proofName) || conflictsWithEdit(member, mutant)
      );

      if (conflict === undefined)
      {
        break;
      }

      // A different edit might fit in this batch. Only skip a prefix that can never take this name.
      if (first === index && blocksProofName(conflict, proofName))
      {
        first++;
      }

      index++;
    }

    const batch = batches[index];

    if (batch === undefined)
    {
      batches.push([mutant]);
    }
    else
    {
      batch.push(mutant);
    }

    firstByName.set(proofName, first === index ? index + 1 : first);
  }

  return batches;
};

const toBatches = (mutants: Mutant[]): MutantBatch[] =>
{
  const [firstMutant, ...otherMutants] = mutants;

  return firstMutant === undefined ? [] : [[firstMutant, ...otherMutants]];
};

const splitBatch = (batch: MutantBatch): MutantBatch[] =>
{
  const middle = Math.ceil(batch.length / 2);

  return [...toBatches(batch.slice(0, middle)), ...toBatches(batch.slice(middle))];
};

const settleEach = (mutants: Mutant[], outcome: MutantOutcome): SettledMutant[] =>
{
  return mutants.map((mutant) => ({ mutant: mutant, outcome: outcome }));
};

// A batch of one settles by the outcome, and a larger one is tried again in halves.
const settleOrSplit = (batch: MutantBatch, outcome: MutantOutcome): BatchJudgement =>
{
  return batch.length === 1
    ? { settled: settleEach(batch, outcome), open: [] }
    : { settled: [], open: splitBatch(batch) };
};

// null where the batch compiles and goes on to its proof.
export const judgeBuild = (params: {
  batch: MutantBatch;
  outcome: BuildOutcome;
  isCutByRun: boolean;
}): BatchJudgement | null =>
{
  switch (params.outcome.kind)
  {
    case 'built':
      return null;
    case 'sources-rejected':
      return settleOrSplit(params.batch, { state: 'not-compiled', message: params.outcome.errors[0].message });
    case 'timed-out':
      return params.isCutByRun
        ? { settled: [], open: [params.batch] }
        : settleOrSplit(params.batch, {
          state: 'undecided',
          message: `the timeout of ${
            formatCount(params.outcome.timeoutSeconds, 'second', 'seconds')
          } stopped the build`,
        });
  }
};

// Of a batch whose build ends with an error that the build of the unchanged project does not, so the compiler met a bug
// of its own in a change.
export const judgeBuildError = (batch: MutantBatch, error: BellError): BatchJudgement =>
{
  return settleOrSplit(batch, { state: 'undecided', message: error.message });
};

const toCaught = (finding: ProofFinding, rootName: PackageName): MutantOutcome =>
{
  // A place counts in the package of its crate, and that of a mutant is the root.
  const place = finding.crateName === rootName ? finding.place : null;

  return { state: 'caught', message: finding.message, place: place };
};

type ProofJudgementInput = {
  batch: MutantBatch;
  outcome: ProofOutcome;
  proofSources: SourceFile[];
  rootName: PackageName;
  // Whether the try had less than its full time, because the run ends.
  isCutByRun: boolean;
};

const listNamingFindings = (mutant: Mutant, input: ProofJudgementInput): ProofFinding[] =>
{
  return input.outcome.findings.entries.filter((finding) =>
  {
    const subject = finding.crateName === input.rootName ? findFindingSubject(finding, input.proofSources) : null;

    return subject !== null && isSubjectOf(subject, mutant.mutatedFunction.proofName);
  });
};

// Of a mutant that was proved with others; null where the findings leave it open.
const findSharedOutcome = (mutant: Mutant, input: ProofJudgementInput): MutantOutcome | null =>
{
  const findings = listNamingFindings(mutant, input);
  const refusal = findings.find((finding) => finding.isRefusal);
  const [firstFinding] = findings;

  if (refusal !== undefined)
  {
    return toCaught(refusal, input.rootName);
  }

  // A missing finding may refuse it.
  return firstFinding === undefined || !input.outcome.findings.isComplete
    ? null
    : { state: 'undecided', message: firstFinding.message };
};

// Of a mutant that was proved alone: it is the one change against a project whose proof passed, so any refusal is of it.
const getSingleOutcome = (mutant: Mutant, input: ProofJudgementInput): MutantOutcome =>
{
  const findings = [...listNamingFindings(mutant, input), ...input.outcome.findings.entries];
  const refusal = findings.find((finding) => finding.isRefusal);

  if (refusal !== undefined)
  {
    return toCaught(refusal, input.rootName);
  }

  const rootAnswer = input.outcome.crates.find((crate) => crate.name === input.rootName)?.answer;
  const answerText = rootAnswer === undefined ? 'the proof gave no answer' : formatProofAnswerClause(rootAnswer);

  return { state: 'undecided', message: findings[0]?.message ?? answerText };
};

// Settles at least one mutant or returns smaller batches alone, but for a try the end of the run cut.
export const judgeProof = (params: ProofJudgementInput): BatchJudgement =>
{
  const [firstMutant, ...otherMutants] = params.batch;

  if (isEveryPackageAccepted(params.outcome.crates))
  {
    return { settled: settleEach(params.batch, { state: 'survived' }), open: [] };
  }

  if (params.isCutByRun && params.outcome.crates.some(isTimedOutPackage))
  {
    return { settled: [], open: [params.batch] };
  }

  if (otherMutants.length === 0)
  {
    return { settled: settleEach(params.batch, getSingleOutcome(firstMutant, params)), open: [] };
  }

  const settled = params.batch.flatMap((mutant): SettledMutant[] =>
  {
    const outcome = findSharedOutcome(mutant, params);

    return outcome === null ? [] : [{ mutant: mutant, outcome: outcome }];
  });
  const settledMutants = settled.map((entry) => entry.mutant);
  const openMutants = params.batch.filter((mutant) => !settledMutants.includes(mutant));

  return { settled: settled, open: settled.length === 0 ? splitBatch(params.batch) : toBatches(openMutants) };
};
