import type { SourceFile } from './package/sources.ts';
import type { ProofFinding } from './proof-system.ts';

import { INTERNAL_CRATES_FOLDER_NAME, PROGRAMS_FOLDER_NAME, PROOFS_FOLDER_NAME } from './source-folders.ts';

// What a name in a proof says of a function, by the proofName of FunctionContract.

// Such as proofs/Lib.antt, bins/serve/proofs/Lib.antt for a program, or crates/codec/proofs/Lib.antt for an internal
// crate.
const proofPathPattern = new RegExp(
  `^(?:(?:${PROGRAMS_FOLDER_NAME}|${INTERNAL_CRATES_FOLDER_NAME})/[^/]+/)?${PROOFS_FOLDER_NAME}/`,
  'u',
);

// A declaration starts in the first column, and each of its later lines is indented, a comment, or a closing bracket.
const declarationStartPattern = /^[^\s\-}\])|]/u;

// The name behind the words that may stand before it. A name AnTT reserves stands between marks, as «open».
const declaredNamePattern = /^(?:(?:pub|abbrev|sealed|unfoldable)\s+)*(?:«(?<marked>[^»]+)»|(?<plain>[^\s{(:]+))/u;

// The words that start a declaration without the name of a proof. One that is also the name of a function makes its proof
// look nameless, which claims nothing.
const namelessWords = [
  'from',
  'use',
  'mod',
  'module',
  'package',
  'open',
  'record',
  'data',
  'axiom',
  'symbol',
  'mutual',
  'ruleset',
  'infix',
  'infixl',
  'infixr',
  'unfold',
  'unfolding',
];

// What the declaration that starts in the line is called; null for one of no proof, and for any other line.
const findDeclaredName = (line: string): string | null =>
{
  const name = declarationStartPattern.test(line) ? declaredNamePattern.exec(line)?.groups : undefined;
  const plainName = name?.['plain'];

  if (plainName !== undefined)
  {
    return namelessWords.includes(plainName) ? null : plainName;
  }

  return name?.['marked'] ?? null;
};

const listLines = (source: SourceFile): string[] =>
{
  return new TextDecoder().decode(source.content).split('\n');
};

// The name a finding is about: the function of its goal, or for an error in a hand-written proof what that proof is
// called. null for any other error. The sources are those of the crate of the finding.
export const findFindingSubject = (finding: ProofFinding, sources: SourceFile[]): string | null =>
{
  if (finding.proofName !== null)
  {
    return finding.proofName;
  }

  const place = finding.place;

  if (place === null || !proofPathPattern.test(place.path))
  {
    return null;
  }

  const source = sources.find((file) => file.path === place.path);
  const linesUpToPlace = source === undefined ? [] : listLines(source).slice(0, place.line);

  return findDeclaredName(linesUpToPlace.findLast((line) => declarationStartPattern.test(line)) ?? '');
};

// Whether a subject is about the function: a goal names the function itself, and a hand-written proof is called like it or
// like one of its goals, whose name follows behind a hyphen.
export const isSubjectOf = (subject: string, proofName: string): boolean =>
{
  return subject === proofName || subject.startsWith(`${proofName}-`);
};

const SIZE_PROOF_ENDING = '-size';

// The proofName of each function that has its size in a hand-written proof. The compiler asks for the size of each total
// function that can call itself, also through others, and takes one of no other function.
export const listProofNamesWithSize = (sources: SourceFile[]): string[] =>
{
  return sources
    .filter((source) => proofPathPattern.test(source.path))
    .flatMap(listLines)
    .map(findDeclaredName)
    .filter((name) => name !== null)
    .filter((name) => name.endsWith(SIZE_PROOF_ENDING))
    .map((name) => name.slice(0, -SIZE_PROOF_ENDING.length));
};

// Whether one subject can be about two functions, since a hyphen also joins the parts of a proofName, as those of codec
// and codec-encode.
export const canShareSubject = (leftProofName: string, rightProofName: string): boolean =>
{
  return isSubjectOf(leftProofName, rightProofName) || isSubjectOf(rightProofName, leftProofName);
};
