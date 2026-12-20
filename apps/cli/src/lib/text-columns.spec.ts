import { describe, expect, it } from 'vitest';

import { formatTextColumns } from './text-columns.ts';

describe('formatTextColumns', () =>
{
  it('pads each cell but the last to the widest cell of its column and joins the cells by two spaces', () =>
  {
    const lines = formatTextColumns([
      ['Package', 'Locked', 'Newest'],
      ['json', '1.0.0', '2.0.0'],
      ['acme__file_path', '10.0.0', '11.0.0, held'],
    ]);

    expect(lines).toEqual([
      'Package          Locked  Newest',
      'json             1.0.0   2.0.0',
      'acme__file_path  10.0.0  11.0.0, held',
    ]);
  });

  it('formats no line for no row', () =>
  {
    expect(formatTextColumns([])).toEqual([]);
  });
});
