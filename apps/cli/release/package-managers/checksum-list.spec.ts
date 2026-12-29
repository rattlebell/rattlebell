import { sha256HexToIntegrity } from '@rattlebell/archive/integrity';
import { describe, expect, it } from 'vitest';

import { getListedIntegrity, parseChecksumList } from './checksum-list.ts';

const FIRST_DIGEST = '1'.repeat(64);
const SECOND_DIGEST = '2'.repeat(64);

describe('parseChecksumList', () =>
{
  it('reads the digest of each file, as sha256sum prints it on Linux and on Windows', () =>
  {
    const checksums = parseChecksumList(
      `${FIRST_DIGEST}  bell-linux-x64.tar.gz\n${SECOND_DIGEST} *bell-windows-x64.zip\n`,
    );

    expect(checksums).toEqual(
      new Map([
        ['bell-linux-x64.tar.gz', sha256HexToIntegrity(FIRST_DIGEST)],
        ['bell-windows-x64.zip', sha256HexToIntegrity(SECOND_DIGEST)],
      ]),
    );
  });

  it.each([
    'sha256sum: bell-windows-x64.zip: No such file or directory',
    `${FIRST_DIGEST.slice(1)}  bell-windows-x64.zip`,
    FIRST_DIGEST,
  ])('refuses the line "%s" and names it', (line) =>
  {
    expect(() => parseChecksumList(`${SECOND_DIGEST}  bell-linux-x64.tar.gz\n${line}\n`)).toThrow(line);
  });
});

describe('getListedIntegrity', () =>
{
  it('names the file the list lacks', () =>
  {
    const checksums = parseChecksumList(`${FIRST_DIGEST}  bell-linux-x64.tar.gz\n`);

    expect(getListedIntegrity(checksums, 'bell-linux-x64.tar.gz')).toBe(sha256HexToIntegrity(FIRST_DIGEST));
    expect(() => getListedIntegrity(checksums, 'bell-windows-x64.zip'))
      .toThrow('The list of the checksums holds no line for bell-windows-x64.zip.');
  });
});
