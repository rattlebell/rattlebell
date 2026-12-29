import type { Integrity } from '@rattlebell/contract/versions';

import { sha256HexToIntegrity } from '@rattlebell/archive/integrity';
import { sha256HexDigestExpression } from '@rattlebell/contract/versions';

const parseChecksumLine = (line: string): [fileName: string, integrity: Integrity] =>
{
  // sha256sum marks a file it read as binary with an asterisk, which it does on Windows alone.
  const [, hexDigest, fileName] = /^(\S+) [ *](.+)$/u.exec(line) ?? [];

  if (hexDigest === undefined || fileName === undefined || !sha256HexDigestExpression.test(hexDigest))
  {
    throw new Error(`The list of the checksums holds a line sha256sum does not print: ${line}`);
  }

  return [fileName, sha256HexToIntegrity(hexDigest)];
};

// The integrity of each file by its name, from what sha256sum prints.
export const parseChecksumList = (text: string): Map<string, Integrity> =>
{
  const lines = text.split('\n').filter((line) => line !== '');

  return new Map(lines.map(parseChecksumLine));
};

export const getListedIntegrity = (checksums: Map<string, Integrity>, fileName: string): Integrity =>
{
  const integrity = checksums.get(fileName);

  if (integrity === undefined)
  {
    throw new Error(`The list of the checksums holds no line for ${fileName}.`);
  }

  return integrity;
};
