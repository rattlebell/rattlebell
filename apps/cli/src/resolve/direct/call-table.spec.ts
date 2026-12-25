import { describe, expect, it } from 'vitest';

import { buildCallTable, parseCallTableLock } from './call-table.ts';

// Stands for SHA-256: another sum for another length, in its form.
const sum = (text: string): string => text.length.toString(16).padStart(64, '0');

const bitsPath = 'x86/antt/X86/Base/Bits.antt';
const bitsText = 'use X86.Base.Words\nuse X86User.Calls\nuse MyX86.Other\n';

describe('parseCallTableLock', () =>
{
  it('reads a sum and a path from each line', () =>
  {
    expect(parseCallTableLock(`${sum('a')}  ${bitsPath}\n`)).toEqual([{ sha256: sum('a'), path: bitsPath }]);
  });

  it.each([
    `${sum('a')} ${bitsPath}`,
    `${sum('a')}  x86/antt/X86/../Bits.antt`,
    `short  ${bitsPath}`,
    `${sum('a')}  ${bitsPath}\n\n${sum('a')}  ${bitsPath}`,
  ])(
    'reads nothing from a lock with the line %s',
    (line) =>
    {
      expect(parseCallTableLock(`${line}\n`)).toBeNull();
    },
  );
});

describe('buildCallTable', () =>
{
  const buildSpecCallTable = (modelText: string | null) =>
  {
    return buildCallTable({
      lock: [{ sha256: sum(bitsText), path: bitsPath }],
      modelTexts: new Map(modelText === null ? [] : [[bitsPath, modelText]]),
      computeSha256Hex: sum,
    });
  };

  it('moves the modules of the model into the one library, with a listing for a folder that has none', () =>
  {
    const licensedText = `-- Copyright 2026 A\n-- SPDX-License-Identifier: Apache-2.0\n${bitsText}`;

    expect(buildSpecCallTable(licensedText)).toEqual([
      { path: 'Base/Bits.antt', text: 'use RattleCallTable.Base.Words\nuse RattleCallTable.Calls\nuse MyX86.Other\n' },
      { path: 'Lib.antt', text: 'pub mod Base\n' },
      { path: 'Base/Lib.antt', text: 'pub mod Bits\n' },
    ]);
  });

  it('makes no table from a file the lock does not name by its sum', () =>
  {
    expect(buildSpecCallTable(`${bitsText}-- more\n`)).toBeNull();
    expect(buildSpecCallTable(null)).toBeNull();
  });
});
