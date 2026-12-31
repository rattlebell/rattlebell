import type { DocsClause, DocsEntry } from '../../resolve/docs/page.ts';

import { joinNeighbors } from '../../lib/join-neighbors.ts';

// The bounds and the clauses of an entry as Rattle writes them, in one text up to the next note, so a note that several
// neighbors share stands below them once.
export const listContractParts = (entry: Pick<DocsEntry, 'bounds' | 'clauses'>): DocsClause[] =>
{
  const bounds = entry.bounds.map((bound): DocsClause => ({ text: `where ${bound}`, note: null }));

  return joinNeighbors([...bounds, ...entry.clauses], (last, next) =>
  {
    return last.note === next.note ? { text: `${last.text}\n${next.text}`, note: last.note } : null;
  });
};
