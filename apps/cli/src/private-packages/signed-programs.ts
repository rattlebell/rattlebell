import type { ServedProgram } from '@rattlebell/contract/checks';
import type { PackageDocument } from '@rattlebell/contract/package-document';

// The registry signs the path of a program of a private package in its query.
const removePathSignature = (path: string): string =>
{
  return path.replace(/\?.*$/su, '');
};

export const listServedPrograms = (document: PackageDocument): ServedProgram[] =>
{
  return document.versions
    .flatMap((version) => version.checks)
    .flatMap((check) => check.state === 'accepted' ? check.programSets ?? [] : [])
    .flatMap((programSet) => programSet.programs)
    .filter((program) => program.state === 'served');
};

// The path with its signature in a document fresh from the registry, by the path without one; null where the document
// lists no such program any more.
export const findSignedPath = (document: PackageDocument, unsignedPath: string): string | null =>
{
  return listServedPrograms(document).find((program) => removePathSignature(program.path) === unsignedPath)?.path
    ?? null;
};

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
                  path: removePathSignature(program.path),
                  licensesPath: removePathSignature(program.licensesPath),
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
