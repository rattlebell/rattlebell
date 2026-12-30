import type { PartChange, PartKind } from './contract-change.ts';

// What happened to the texts of the part, as `+ after`, `- before`, or `before ⇒ after`.
export const formatSpecPartChange = (detail: PartChange<PartKind>): string =>
{
  switch (detail.kind)
  {
    case 'part-added':
      return `+ ${detail.after}`;
    case 'part-removed':
      return `- ${detail.before}`;
    case 'part-changed':
      return `${detail.before} ⇒ ${detail.after}`;
  }
};
