import type { SourcePlace } from '@rattlebell/contract/checks';

export type ProjectProblem = {
  code: string;
  isError: boolean;
  message: string;
  // A null place keeps the note in Output.
  place: SourcePlace | null;
};

// bell reports package-relative paths. Only attach a diagnostic to a file in that project.
export const localPlace = (place: SourcePlace | null): SourcePlace | null =>
{
  if (place === null)
  {
    return null;
  }

  const { path } = place;
  const local = !path.includes('\\') && !/^[a-z]:/iu.test(path)
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

  return local ? place : null;
};
