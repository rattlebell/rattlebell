import { isJsonObject } from './json-text.ts';

// The piece of a schema that counts. Its type follows the literal of isSupported, so while a form is off the parsed type
// does not hold it, and once it is on the compiler names the code that has to decide over it.
export const chooseForm = <TSupported extends boolean, const TForm, const TOtherForm>(
  isSupported: TSupported,
  forms: { supported: TForm; unsupported: TOtherForm; },
): TSupported extends true ? TForm : TOtherForm =>
{
  // The compiler resolves no condition on a type parameter; the value of isSupported is the literal of its type.
  return (isSupported ? forms.supported : forms.unsupported) as TSupported extends true ? TForm : TOtherForm;
};

// Where a key stands that a feature brings to a document.
export type PlannedKey = {
  isSupported: boolean;
  // The top-level key whose entries hold it; null for a top-level key itself.
  holder: string | null;
  key: string;
};

const holdsPlannedKey = (json: Record<string, unknown>, plannedKey: PlannedKey): boolean =>
{
  if (plannedKey.holder === null)
  {
    return Object.hasOwn(json, plannedKey.key);
  }

  const entries = Object.hasOwn(json, plannedKey.holder) ? json[plannedKey.holder] : null;

  return isJsonObject(entries)
    && Object.values(entries).some((entry) => isJsonObject(entry) && Object.hasOwn(entry, plannedKey.key));
};

// What to say of a document with a form this bell knows and does not act on yet; null for one without. The plain fault of
// a schema would call such a key unknown.
export const findUnsupportedKeysFault = (params: {
  // The content of the file, before any schema parsed it.
  json: unknown;
  plannedKeys: PlannedKey[];
  filePath: string;
}): string | null =>
{
  const { json } = params;

  if (!isJsonObject(json))
  {
    return null;
  }

  const keyTexts = params.plannedKeys
    .filter((plannedKey) => !plannedKey.isSupported && holdsPlannedKey(json, plannedKey))
    .map(({ holder, key }) => holder === null ? `"${key}"` : `"${key}" in "${holder}"`);

  if (keyTexts.length === 0)
  {
    return null;
  }

  // Built here, since every run of bell loads this file and only this fault needs the data of the language.
  const listFormat = new Intl.ListFormat('en');

  return `${params.filePath} holds ${listFormat.format(keyTexts)}, which this version of bell does not support yet.`;
};
