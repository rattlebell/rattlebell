import type { SourceFile } from '@rattlebell/proof-system/package/sources';
import type { FormatAnswer, SourceTextPlace } from '@rattlebell/proof-system/proof-system';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

type UnformattedFileRejected = {
  kind: 'rejected';
  path: string;
  message: string;
  place: SourceTextPlace | null;
};

// Its text changed while the formatter worked on it, so another run formats it.
type UnformattedFileChanged = {
  kind: 'changed-meanwhile';
  path: string;
};

export type FormatResultProject = {
  source: 'project';
  // Absolute. Each file path below is relative to this folder.
  projectFolder: string;
  isCheck: boolean;
  // Only for --diff, empty when the formatter would change nothing.
  diff?: string;
  fileCount: number;
  // The files the run wrote; with --check those it would write.
  changed: string[];
  // With --check and --diff, a line in the original file for each entry of changed.
  firstDifferences?: { path: string; line: number; }[];
  // Left as they are: the first needs an edit, the second only another run.
  failed: (UnformattedFileRejected | UnformattedFileChanged)[];
  // Left as they are, through no fault of theirs.
  skipped: { path: string; message: string; }[];
  // Whether the formatter had the proof kit of the toolchain, without which it skips more files.
  hasProofKit: boolean;
};

export type FormatResultStdin = {
  source: 'stdin';
  isCheck: boolean;
  diff?: string;
  isChanged: boolean;
  text: string;
};

export type FormatResult = FormatResultProject | FormatResultStdin;

// A file whose layout differs from the one of the formatter.
export type FileChange = SourceFile & {
  formattedContent: Uint8Array;
};

// What came of a change on disk: this run wrote it, the file held the formatted text already, or it held another text than
// the one the formatter got, or was gone.
export type FileWrite = {
  path: string;
  outcome: 'written' | 'formatted-meanwhile' | 'changed-meanwhile';
};

type JoinedFormatAnswers = {
  changes: FileChange[];
  rejected: UnformattedFileRejected[];
  skipped: FormatResultProject['skipped'];
};

export const isSameContent = (left: Uint8Array, right: Uint8Array): boolean =>
{
  return Buffer.compare(left, right) === 0;
};

// The answers stand in the order of the files.
export const joinFormatAnswers = (files: SourceFile[], answers: FormatAnswer[]): JoinedFormatAnswers =>
{
  const joined: JoinedFormatAnswers = { changes: [], rejected: [], skipped: [] };

  if (answers.length !== files.length)
  {
    throw new Error(`The formatter gave ${answers.length} answers for ${files.length} files.`);
  }

  for (const [index, answer] of answers.entries())
  {
    const file = files[index];

    if (file === undefined)
    {
      continue;
    }

    switch (answer.kind)
    {
      case 'formatted':
        if (!isSameContent(file.content, answer.content))
        {
          joined.changes.push({ ...file, formattedContent: answer.content });
        }

        break;
      case 'rejected':
        joined.rejected.push({ kind: 'rejected', path: file.path, message: answer.message, place: answer.place });
        break;
      case 'unsupported':
        joined.skipped.push({ path: file.path, message: answer.message });
        break;
    }
  }

  return joined;
};

// Count lines in the input without building a diff. For an insertion past a final newline, link the last existing line.
const findFirstDifference = (change: FileChange): { path: string; line: number; } =>
{
  const { content, formattedContent } = change;
  const length = Math.min(content.length, formattedContent.length);
  let line = 1;

  for (let i = 0; i < length && content[i] === formattedContent[i]; i += 1)
  {
    if (content[i] === 0x0a && i + 1 < content.length)
    {
      line += 1;
    }
  }

  return { path: change.path, line: line };
};

export const buildProjectFormatResult = (params: {
  projectFolder: string;
  isCheck: boolean;
  hasProofKit: boolean;
  fileCount: number;
  joined: JoinedFormatAnswers;
  // One for each change; empty with --check, which writes none.
  writes: FileWrite[];
}): FormatResultProject =>
{
  const unwrittenPaths = new Set(
    params.writes.filter((write) => write.outcome !== 'written').map((write) => write.path),
  );
  const changes = params.joined.changes.filter((change) => !unwrittenPaths.has(change.path));
  const changedMeanwhile = params.writes.flatMap((write): UnformattedFileChanged[] =>
  {
    return write.outcome === 'changed-meanwhile' ? [{ kind: write.outcome, path: write.path }] : [];
  });

  return {
    source: 'project',
    projectFolder: params.projectFolder,
    isCheck: params.isCheck,
    fileCount: params.fileCount,
    changed: changes.map((change) => change.path),
    ...(params.isCheck ? { firstDifferences: changes.map(findFirstDifference) } : {}),
    failed: [...params.joined.rejected, ...changedMeanwhile]
      .toSorted((left, right) => compareCodeUnits(left.path, right.path)),
    skipped: params.joined.skipped,
    hasProofKit: params.hasProofKit,
  };
};

const hasDifference = (result: FormatResult): boolean =>
{
  return result.source === 'stdin' ? result.isChanged : result.changed.length > 0;
};

// 2 says that a run without --check mends everything.
export const getFormatExitStatus = (result: FormatResult): number =>
{
  if (result.source === 'project' && result.failed.length > 0)
  {
    return 1;
  }

  return result.isCheck && hasDifference(result) ? 2 : 0;
};
