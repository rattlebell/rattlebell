import type { SourcePlace } from '@rattlebell/contract/checks';
import type { SourceFile } from '@rattlebell/proof-system/package-sources';
import type { FunctionContract, SourceRange } from '@rattlebell/proof-system/proof-system';

import { listProofNamesWithSize } from '@rattlebell/proof-system/proof-names';

import type { Mutant, UnmutatedFunction } from './mutant.ts';

import { listBodyChanges } from './mutation-operators.ts';

const decodeText = (bytes: Uint8Array): string =>
{
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
};

const countLineBreaks = (text: string): number =>
{
  return text.split('\n').length - 1;
};

const findBytePlace = (source: SourceFile, byte: number): SourcePlace =>
{
  const lines = decodeText(source.content.subarray(0, byte)).split('\n');

  return { path: source.path, line: lines.length, column: [...lines.at(-1) ?? ''].length + 1 };
};

export const areOverlapping = (left: SourceRange, right: SourceRange): boolean =>
{
  return left.startByte < right.endByte && right.startByte < left.endByte;
};

type MutantSources = {
  // Every function of the root.
  ownFunctions: FunctionContract[];
  sources: SourceFile[];
  proofNamesWithSize: string[];
};

// The mutants of one function, or why it has none.
const findFunctionMutants = (
  functionContract: FunctionContract,
  context: MutantSources,
): Mutant[] | UnmutatedFunction['reason'] =>
{
  const { path, proofName, isConst, place, body, resultType } = functionContract;

  // The marks total and never_panics alone say nothing about the answer, so every changed value would survive. An
  // incomplete contract may promise more: a clause it inherits could not be read.
  if (functionContract.clauses.length === 0 && functionContract.isComplete)
  {
    return 'no-contract';
  }

  if (body === null)
  {
    return 'no-body';
  }

  const source = context.sources.find((file) => file.path === place.path);
  const bodyText = decodeText(source?.content.subarray(body.startByte, body.endByte) ?? new Uint8Array());
  // The compiler gives a main without a written type that of its exit code, which its body does not answer.
  const changes = listBodyChanges(bodyText, resultType.written === null ? '()' : resultType.resolved);

  if (source === undefined || changes === null)
  {
    return 'unreadable-body';
  }

  const nestedBodies = context.ownFunctions
    .filter((other) => other.place.path === place.path)
    .map((other) => other.body)
    .filter((other) => other !== null && other.startByte > body.startByte && other.endByte < body.endByte);

  const mutants = changes.map((change): Mutant =>
  {
    const startByte = body.startByte + Buffer.byteLength(bodyText.slice(0, change.start));

    return {
      mutatedFunction: {
        path: path,
        proofName: proofName,
        isConst: isConst,
        hasSizeProof: context.proofNamesWithSize.includes(proofName),
      },
      kind: change.kind,
      place: findBytePlace(source, startByte),
      range: { startByte: startByte, endByte: startByte + Buffer.byteLength(change.original) },
      original: change.original,
      replacement: change.replacement,
    };
  });
  const ownMutants = mutants.filter((mutant) =>
  {
    return mutant.kind === 'result'
      || !nestedBodies.some((nestedBody) => nestedBody !== null && areOverlapping(nestedBody, mutant.range));
  });

  return ownMutants.length === 0 ? 'no-mutant' : ownMutants;
};

type ListedMutants = {
  // In the order of the functions, and in the order of the source within one.
  mutants: Mutant[];
  unmutatedFunctions: UnmutatedFunction[];
};

export const listMutants = (params: {
  // Those a mutant is asked of.
  functions: FunctionContract[];
  // Every one of the root.
  ownFunctions: FunctionContract[];
  sources: SourceFile[];
}): ListedMutants =>
{
  const context = {
    ownFunctions: params.ownFunctions,
    sources: params.sources,
    proofNamesWithSize: listProofNamesWithSize(params.sources),
  };
  const listed: ListedMutants = { mutants: [], unmutatedFunctions: [] };

  for (const functionContract of params.functions)
  {
    const found = findFunctionMutants(functionContract, context);

    if (typeof found === 'string')
    {
      listed.unmutatedFunctions.push({ path: functionContract.path, place: functionContract.place, reason: found });
    }
    else
    {
      listed.mutants.push(...found);
    }
  }

  return listed;
};

// One of each function, then the next of each, so that a bound cuts no function off as a whole.
export const orderMutants = (mutants: Mutant[]): Mutant[] =>
{
  const mutantsByFunction = Map.groupBy(mutants, (mutant) => mutant.mutatedFunction.path);
  const rounds = [...mutantsByFunction.values()].flatMap((functionMutants) =>
  {
    return functionMutants.map((mutant, round) => ({ mutant: mutant, round: round }));
  });

  return rounds.toSorted((left, right) => left.round - right.round).map((entry) => entry.mutant);
};

// The bytes of one file with its mutants in it, none of which overlaps another. Every later line keeps its number.
export const plantMutants = (content: Uint8Array, mutants: Mutant[]): Uint8Array =>
{
  const parts: Uint8Array[] = [];
  let copiedUpTo = 0;

  for (const mutant of mutants.toSorted((left, right) => left.range.startByte - right.range.startByte))
  {
    const lostLineCount = countLineBreaks(mutant.original) - countLineBreaks(mutant.replacement);

    parts.push(
      content.subarray(copiedUpTo, mutant.range.startByte),
      Buffer.from(mutant.replacement + '\n'.repeat(Math.max(lostLineCount, 0))),
    );
    copiedUpTo = mutant.range.endByte;
  }

  return Buffer.concat([...parts, content.subarray(copiedUpTo)]);
};
