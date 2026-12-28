import type { ForeignDependency, ImportDecision } from './package.ts';

import { formatShortList } from '../../lib/format-limited-list.ts';
import { quoteShortLine } from '../../resolve/foreign-text.ts';

// A further crate in the folder of the package has no folder of its own to import it in, so the user learns here which
// of its dependencies the package lacks.
export const listLackedDependencyDecisions = (params: {
  // The further crate with its dependencies.
  crateName: string;
  dependencies: ForeignDependency[];
  // The crates the package depends on.
  packageCrateNames: ReadonlySet<string>;
}): ImportDecision[] =>
{
  const lackedNames = params.dependencies
    .filter((dependency) =>
    {
      return dependency.source.kind !== 'same-folder' && !params.packageCrateNames.has(dependency.crateName);
    })
    .map((dependency) => dependency.crateName);

  return lackedNames.length === 0 ? [] : [{
    key: 'dependencies',
    text: `The crate ${quoteShortLine(params.crateName)} in the same folder also depends on ${
      formatShortList(lackedNames.map(quoteShortLine))
    }, so add what it needs if you keep it in this package`,
  }];
};
