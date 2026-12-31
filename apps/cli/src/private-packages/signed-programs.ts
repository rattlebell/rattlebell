import type { ServedProgram } from '@rattlebell/contract/checks';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { removeUrlQuery } from '@rattlebell/contract/client';

export const listServedPrograms = (document: PackageDocument): ServedProgram[] =>
{
  return document.versions
    .flatMap((version) => version.checks)
    .flatMap((check) => check.state === 'accepted' ? check.programSets ?? [] : [])
    .flatMap((programSet) => programSet.programs)
    .filter((program) => program.state === 'served');
};

// The path of the program with its signature, in a document fresh from the registry; null where the document lists the
// program no more. Never found by the path, since two programs may differ in the query alone, which the signature takes
// along.
export const findSignedPath = (
  document: PackageDocument,
  wanted: Pick<ServedProgram, 'integrity' | 'name' | 'target'>,
): string | null =>
{
  const found = listServedPrograms(document).find((program) =>
  {
    return program.integrity === wanted.integrity && program.name === wanted.name && program.target === wanted.target;
  });

  return found?.path ?? null;
};

// The registry signs both paths of a program of a private package in their query.
export const removeProgramSignatures = (document: PackageDocument): PackageDocument =>
{
  return {
    ...document,
    versions: document.versions.map((version) =>
    {
      return {
        ...version,
        checks: version.checks.map((check) =>
        {
          if (check.state !== 'accepted' || check.programSets === undefined)
          {
            return check;
          }

          const programSets = check.programSets.map((programSet) =>
          {
            const programs = programSet.programs.map((program) =>
            {
              return program.state === 'served'
                ? {
                  ...program,
                  path: removeUrlQuery(program.path),
                  licensesPath: removeUrlQuery(program.licensesPath),
                }
                : program;
            });

            return { ...programSet, programs: programs };
          });

          return { ...check, programSets: programSets };
        }),
      };
    }),
  };
};
