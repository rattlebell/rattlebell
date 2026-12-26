import type { ProofCrate, ProofProject } from '../proof-system.ts';
import type { ToolReport, ToolReportReader } from './diagnostic-lines.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

export const buildSpecCrate = (
  name: string,
  fields: Partial<Omit<ProofCrate, 'name' | 'dependencyNames'>> & { dependencyNames?: string[]; } = {},
): ProofCrate =>
{
  return {
    version: versionSchema.parse('1.0.0'),
    kind: 'library',
    folderPath: `/packages/${name}`,
    rootFilePath: 'src/lib.rt',
    unprovedModules: [],
    axioms: [],
    ...fields,
    name: packageNameSchema.parse(name),
    dependencyNames: (fields.dependencyNames ?? []).map((dependencyName) => packageNameSchema.parse(dependencyName)),
  };
};

// The library acme__top, which depends on acme__middle, which depends on acme__base.
export const specProject: ProofProject = {
  crates: [
    buildSpecCrate('acme__base'),
    buildSpecCrate('acme__middle', { dependencyNames: ['acme__base'] }),
    buildSpecCrate('acme__top', { dependencyNames: ['acme__middle'] }),
  ],
};

// Reads the lines as the tool writes them; a text stands for itself, and an object for its JSON.
export const readSpecLines = <TFindings, TEnd>(
  reader: ToolReportReader<TFindings, TEnd>,
  lines: (string | Record<string, unknown>)[],
): ToolReport<TFindings, TEnd> =>
{
  return lines.reduce<ToolReport<TFindings, TEnd>>((report, line) =>
  {
    return reader.takeLine(report, typeof line === 'string' ? line : JSON.stringify({ version: 1, ...line }));
  }, reader.emptyReport);
};
