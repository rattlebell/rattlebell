import type { SourceTextPlace } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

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

type FormatResultProject = {
  source: 'project';
  isCheck: boolean;
  fileCount: number;
  // The files the run wrote; with --check those it would write.
  changed: string[];
  // Left as they are: the first needs an edit, the second only another run.
  failed: (UnformattedFileRejected | UnformattedFileChanged)[];
  // Left as they are, through no fault of theirs.
  skipped: { path: string; message: string; }[];
};

type FormatResultStdin = {
  source: 'stdin';
  isCheck: boolean;
  isChanged: boolean;
  text: string;
};

export type FormatResult = FormatResultProject | FormatResultStdin;

export const fmtCommand: Command<'fmt', FormatResult> = {
  run: () => Promise.reject(new Error('bell formats no source yet.')),
  blocks: () => [],
};
