export type LineFields = Record<string, unknown>;

export const buildCrateLine = (crate: string, fields: LineFields = {}): LineFields =>
{
  return { reason: 'crate', crate: crate, marks: [], unconfined: false, ...fields };
};

export const rootCrateLine = buildCrateLine('acme__top');

export const buildPlace = (line: number, file = 'acme__top/src/lib.rt'): LineFields =>
{
  return { file: file, line: line, column: 1 };
};

// A function of acme__top, unless the fields name another path and place.
export const buildFunctionLine = (name: string, fields: LineFields = {}): LineFields =>
{
  return {
    reason: 'function',
    name: name,
    path: `acme__top::${name}`,
    at: buildPlace(1),
    body: null,
    antt: { name: name },
    const: false,
    header: 'fn volume()',
    from_macro: false,
    owner: null,
    exported: true,
    implementation: 'written',
    marks: [],
    generics: [],
    bounds: [],
    parameters: [],
    result: { written: null, resolved: '()' },
    clauses: [],
    clauses_complete: true,
    ...fields,
  };
};

export const buildClause = (fields: LineFields): LineFields =>
{
  return { kind: 'ensures', name: null, text: '⊤', values: {}, starred: false, at: null, ...fields };
};

export const buildFinishedLine = (counts: { functions?: number; types?: number; } = {}): LineFields =>
{
  return { reason: 'contracts-finished', exit_status: 0, functions: 0, types: 0, message: null, ...counts };
};

export const refusedLine = { ...buildFinishedLine(), exit_status: 101 };

// The lines and a last line that counts them.
export const addFinishedLine = (lines: LineFields[]): LineFields[] =>
{
  const countLines = (reason: string): number =>
  {
    return lines.filter((line) => line['reason'] === reason).length;
  };

  return [...lines, buildFinishedLine({ functions: countLines('function'), types: countLines('type') })];
};
