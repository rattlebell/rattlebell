import { CALL_TABLE_LIBRARY_NAME } from './recipe.ts';

type CallTableFile = {
  // Relative to the folder of the library.
  path: string;
  text: string;
};

type LockLine = {
  sha256: string;
  // Relative to the folder of the model of x86, such as x86/antt/X86/Base/Bits.antt.
  path: string;
};

const LOCK_LINE_PATTERN = /^([0-9a-f]{64}) {2}((?:[A-Za-z0-9_-]+\/){3}(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.antt)$/u;

// The files of the model the table is made of; null for a lock with a line of another form.
export const parseCallTableLock = (text: string): LockLine[] | null =>
{
  const lines = text.split('\n').filter((line) => line !== '').map((line): LockLine | null =>
  {
    const match = LOCK_LINE_PATTERN.exec(line);

    return match === null || match[1] === undefined || match[2] === undefined
      ? null
      : { sha256: match[1], path: match[2] };
  });

  return lines.every((line) => line !== null) ? lines : null;
};

// A release heads each file with a licence the sums of the lock leave out.
const removeLicense = (text: string): string =>
{
  if (!text.startsWith('-- Copyright '))
  {
    return text;
  }

  const lines = text.split('\n');
  const headEnd = lines.findIndex((line) => !line.startsWith('--'));
  const lastIndex = lines.findIndex((line) => /^-- (?:SPDX-License-Identifier: |Modified by )/u.test(line));

  return lastIndex === -1 || (headEnd !== -1 && headEnd < lastIndex) ? text : lines.slice(lastIndex + 1).join('\n');
};

// The modules of both libraries of the model become modules of the one library of the table.
const renameModules = (text: string): string =>
{
  return text
    .replaceAll(/(?<![A-Za-z0-9_])X86\.(?=[A-Z])/gu, `${CALL_TABLE_LIBRARY_NAME}.`)
    .replaceAll(/(?<![A-Za-z0-9_])X86User\.(?=[A-Z])/gu, `${CALL_TABLE_LIBRARY_NAME}.`);
};

// The library of the table of system calls, which the call_table rule of Rattle makes from the model of x86. Null when a
// file of the model is not the one the lock names; the compiler knows the hash of the library besides.
export const buildCallTable = (params: {
  lock: LockLine[];
  // The text of each file of the model by its path in the lock.
  modelTexts: Map<string, string>;
  computeSha256Hex: (text: string) => string;
}): CallTableFile[] | null =>
{
  const { lock, modelTexts, computeSha256Hex } = params;
  const files = new Map<string, string>();
  const childNames = new Map<string, Set<string>>();

  for (const line of lock)
  {
    const modelText = modelTexts.get(line.path);

    if (modelText === undefined)
    {
      return null;
    }

    const text = removeLicense(modelText);

    if (computeSha256Hex(text) !== line.sha256)
    {
      return null;
    }

    const modulePath = line.path.split('/').slice(3).join('/');
    const segments = modulePath.slice(0, -'.antt'.length).split('/');

    files.set(modulePath, renameModules(text));

    for (const [index, segment] of segments.entries())
    {
      const parent = segments.slice(0, index).join('/');
      const names = childNames.get(parent) ?? new Set();

      names.add(segment);
      childNames.set(parent, names);
    }
  }

  // A folder without a module of its name gets one that lists what it holds.
  const listings = [...childNames].filter(([parent]) => !files.has(`${parent}.antt`)).map(([parent, names]) =>
  {
    return {
      path: parent === '' ? 'Lib.antt' : `${parent}/Lib.antt`,
      text: [...names].map((name) => `pub mod ${name}\n`).join(''),
    };
  });

  return [...[...files].map(([path, text]) => ({ path: path, text: text })), ...listings];
};
