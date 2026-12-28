import type { KeyStatement } from './foreign-keys.ts';
import type { ForeignKey } from './foreign-package.ts';

// The tools of the Foundation and Rattlery take - and _ for one character.
export const toCrateName = (packageName: string): string =>
{
  return packageName.replaceAll('-', '_');
};

// The names of the package that are not the one of its crate, which rattlebell.json takes.
export const listOtherNames = (crateName: string, statements: KeyStatement[]): ForeignKey[] =>
{
  return statements
    .filter((statement) => statement.value !== null && toCrateName(statement.value) !== crateName)
    .map((statement) =>
    {
      return { file: statement.file, key: statement.key, value: statement.value, nearKey: 'name' };
    });
};
