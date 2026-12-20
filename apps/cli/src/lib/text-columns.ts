const COLUMN_GAP = '  ';

const measureColumnWidths = (rows: string[][]): number[] =>
{
  const columnCount = Math.max(0, ...rows.map((row) => row.length));

  return Array.from({ length: columnCount }, (_, index) =>
  {
    return Math.max(...rows.map((row) => row[index]?.length ?? 0));
  });
};

// Each cell but the last of a row padded to the widest cell of its column, so every column starts at one position.
export const formatTextColumns = (rows: string[][]): string[] =>
{
  const columnWidths = measureColumnWidths(rows);

  return rows.map((row) =>
  {
    const cells = row.map((cell, index) =>
    {
      return index === row.length - 1 ? cell : cell.padEnd(columnWidths[index] ?? 0);
    });

    return cells.join(COLUMN_GAP);
  });
};
