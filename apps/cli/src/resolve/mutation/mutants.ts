import type { SourcePlace } from '@rattlebell/contract/checks';
import type { UnmutatedFunction } from '@rattlebell/contract/mutate-command';
import type { SourceFile } from '@rattlebell/proof-system/package/sources';
import type { SourceFunction, SourceRange } from '@rattlebell/proof-system/proof-system';

import { listProofNamesWithSize } from '@rattlebell/proof-system/proof-names';
import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';

import type { Mutant } from './mutant.ts';

import { listBodyChanges } from './mutation-operators.ts';

const decodeText = (bytes: Uint8Array): string =>
{
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
};

const countLineBreaks = (text: string): number =>
{
  return text.split('\n').length - 1;
};

type FindBytePlace = (source: SourceFile, byte: number) => SourcePlace;

// Most changes follow each other in the source. Read only the text since the last one. A nested function can
// take us back to an earlier byte, in which case we count from the start of the file again.
const createBytePlaceReader = (): FindBytePlace =>
{
  let previous: { place: SourcePlace; byte: number; } | null = null;

  return (source, byte) =>
  {
    const start = previous?.place.path === source.path && previous.byte <= byte ? previous : null;
    const lines = decodeText(source.content.subarray(start?.byte ?? 0, byte)).split('\n');
    const column = lines.length === 1 ? start?.place.column ?? 1 : 1;
    const place = {
      path: source.path,
      line: (start?.place.line ?? 1) + lines.length - 1,
      column: column + [...lines.at(-1) ?? ''].length,
    };

    previous = { place: place, byte: byte };

    return place;
  };
};

export const areOverlapping = (left: SourceRange, right: SourceRange): boolean =>
{
  return left.startByte < right.endByte && right.startByte < left.endByte;
};

// A function can contain one we did not select. Search the bodies of its file, starting just after its own opening brace.
const indexBodies = (functions: SourceFunction[]): Map<string, SourceRange[]> =>
{
  const files = new Map<string, SourceRange[]>();

  for (const { body, place } of functions)
  {
    if (body !== null)
    {
      getOrBuildValue(files, place.path, () => []).push(body);
    }
  }

  for (const bodies of files.values())
  {
    bodies.sort((left, right) => left.startByte - right.startByte);
  }

  return files;
};

const findNestedBodies = (bodies: SourceRange[], body: SourceRange): SourceRange[] =>
{
  let start = 0;
  let end = bodies.length;

  while (start < end)
  {
    const middle = Math.floor((start + end) / 2);
    const other = bodies[middle];

    if (other !== undefined && other.startByte <= body.startByte)
    {
      start = middle + 1;
    }
    else
    {
      end = middle;
    }
  }

  const nested: SourceRange[] = [];

  for (let index = start; index < bodies.length; index++)
  {
    const other = bodies[index];

    if (other === undefined || other.startByte >= body.endByte)
    {
      break;
    }

    if (other.endByte < body.endByte)
    {
      nested.push(other);
    }
  }

  return nested;
};

type MutantSources = {
  findBytePlace: FindBytePlace;
  bodies: Map<string, SourceRange[]>;
  sources: Map<string, SourceFile>;
  proofNamesWithSize: Set<string>;
};

// The mutants of one function, or why it has none.
const findFunctionMutants = (
  sourceFunction: SourceFunction,
  context: MutantSources,
): Mutant[] | UnmutatedFunction['reason'] =>
{
  const { path, proofName, isConst, place, body, resultType } = sourceFunction;

  // The marks total and never_panics alone say nothing about the answer, so every changed value would survive.
  if (!sourceFunction.hasContract)
  {
    return 'no-contract';
  }

  if (body === null)
  {
    return 'no-body';
  }

  const source = context.sources.get(place.path);
  const bodyText = decodeText(source?.content.subarray(body.startByte, body.endByte) ?? new Uint8Array());
  const changes = listBodyChanges(bodyText, resultType);

  if (source === undefined || changes === null)
  {
    return 'unreadable-body';
  }

  const nestedBodies = findNestedBodies(context.bodies.get(place.path) ?? [], body);
  const hasSizeProof = context.proofNamesWithSize.has(proofName);

  // listBodyChanges orders edits by their start. Two edits can start at the very same byte.
  let startByte = body.startByte;
  let previousStart = 0;
  const mutants = changes.map((change): Mutant =>
  {
    startByte += Buffer.byteLength(bodyText.slice(previousStart, change.start));
    previousStart = change.start;

    return {
      mutatedFunction: { path: path, proofName: proofName, isConst: isConst, hasSizeProof: hasSizeProof },
      kind: change.kind,
      place: context.findBytePlace(source, startByte),
      range: { startByte: startByte, endByte: startByte + Buffer.byteLength(change.original) },
      original: change.original,
      replacement: change.replacement,
    };
  });
  const ownMutants = mutants.filter((mutant) =>
  {
    return mutant.kind === 'result'
      || !nestedBodies.some((nestedBody) => areOverlapping(nestedBody, mutant.range));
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
  functions: SourceFunction[];
  // Every one of the root.
  ownFunctions: SourceFunction[];
  sources: SourceFile[];
}): ListedMutants =>
{
  const context = {
    findBytePlace: createBytePlaceReader(),
    bodies: indexBodies(params.ownFunctions),
    sources: new Map(params.sources.map((file) => [file.path, file])),
    proofNamesWithSize: new Set(listProofNamesWithSize(params.sources)),
  };
  const listed: ListedMutants = { mutants: [], unmutatedFunctions: [] };

  for (const sourceFunction of params.functions)
  {
    const found = findFunctionMutants(sourceFunction, context);

    if (typeof found === 'string')
    {
      listed.unmutatedFunctions.push({ path: sourceFunction.path, place: sourceFunction.place, reason: found });
    }
    else
    {
      for (const mutant of found)
      {
        listed.mutants.push(mutant);
      }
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
