import { z } from 'zod';

import type { BellError, BellResult } from './errors.ts';
import type { Version } from './versions.ts';

import { compareCodeUnits } from './code-unit-order.ts';
import {
  CRATE_NAME_READ_MAX_LENGTH,
  PACKAGE_LOCAL_NAME_MAX_LENGTH,
  SCOPE_MAX_LENGTH,
  SCRIPT_NAME_MAX_LENGTH,
  TEST_FILE_NAME_MAX_LENGTH,
} from './limits.ts';

const SEGMENTS_PATTERN = '[a-z0-9]+(?:_[a-z0-9]+)*';
// A crate name without the scope separator, the form of a scope and of a library crate; Rattle refuses a crate name
// that starts with a digit.
const FLAT_CRATE_NAME_PATTERN = '[a-z][a-z0-9]*(?:_[a-z0-9]+)*';
const SCOPE_SEPARATOR = '__';
// No package name holds three underscores in a row, so no internal crate bears the name of a package.
const INTERNAL_CRATE_SEPARATOR = '___';

const flatCrateNameExpression = new RegExp(`^${FLAT_CRATE_NAME_PATTERN}$`, 'u');
const packageNameGrammarExpression = new RegExp(
  `^(?:${FLAT_CRATE_NAME_PATTERN}${SCOPE_SEPARATOR})?${SEGMENTS_PATTERN}$`,
  'u',
);
const leadingDigitExpression = /^[0-9]/u;

// The compiler refuses these as crate names: parse_name in compiler/cli/src/arguments.rt of the Rattle repository.
const rattleKeywordCrateNames = ['crate', 'self', 'super', 'extern'];
// The library crates of every Rattle build; a package of one of these names could never be linked beside them.
const rattleLibraryCrateNames = ['core', 'os', 'access', 'heap', 'global', 'alloc', 'std', 'arena', 'bump'];
const reservedCrateNamePattern = [...rattleKeywordCrateNames, ...rattleLibraryCrateNames].join('|');

// The whole rule of a package name in one expression, so the JSON Schema of the manifest carries it to an editor. The
// first two lookaheads touch a flat name alone: a scope starts with a letter, and no reserved name holds the separator.
const packageNameExpression = new RegExp(
  `^(?![0-9])(?!(?:${reservedCrateNamePattern})$)(?:(?=.{1,${SCOPE_MAX_LENGTH}}${SCOPE_SEPARATOR})${FLAT_CRATE_NAME_PATTERN}${SCOPE_SEPARATOR})?(?=.{1,${PACKAGE_LOCAL_NAME_MAX_LENGTH}}$)${SEGMENTS_PATTERN}$`,
  'u',
);

type PackageNameFault = 'upper-case' | 'grammar' | 'leading-digit' | 'too-long' | 'reserved';

const packageNameFaultMessages: Record<PackageNameFault, string> = {
  'upper-case': 'holds an upper-case letter',
  'grammar': 'is not letters and digits in segments joined by single underscores',
  'leading-digit': 'starts with a digit',
  'too-long': `is longer than ${SCOPE_MAX_LENGTH} characters of scope or ${PACKAGE_LOCAL_NAME_MAX_LENGTH} of name`,
  'reserved': 'is a keyword or a library crate of Rattle',
};

const PACKAGE_NAME_FIX =
  'Use lower-case letters and digits in segments joined by single underscores, such as file_path. Write a scoped name as @scope/name, which is the crate scope__name.';

const splitPackageScope = (text: string): { scope: string | null; local: string; } =>
{
  const separatorIndex = text.indexOf(SCOPE_SEPARATOR);

  if (separatorIndex === -1)
  {
    return { scope: null, local: text };
  }

  return { scope: text.slice(0, separatorIndex), local: text.slice(separatorIndex + SCOPE_SEPARATOR.length) };
};

// The name of a package within its scope: file_path for acme__file_path. A flat name stays as it is, and so does any
// other text without the scope separator, such as a word of a search.
export const removePackageScope = (text: string): string =>
{
  return splitPackageScope(text).local;
};

// The name of a folder that holds one crate of a package. It is safe as the name of a file.
const crateFolderNameSchema = z.string()
  .max(PACKAGE_LOCAL_NAME_MAX_LENGTH)
  .regex(new RegExp(`^${SEGMENTS_PATTERN}$`, 'u'));

// A program of a package, as a person types it: serve for bins/serve, and for a package whose root is a program the
// name of the package within its scope.
export const programNameSchema = crateFolderNameSchema.brand<'ProgramName'>();

export type ProgramName = z.infer<typeof programNameSchema>;

// An internal crate of a package by its folder: codec for crates/codec.
export const internalCrateFolderNameSchema = crateFolderNameSchema.brand<'InternalCrateFolderName'>();

export type InternalCrateFolderName = z.infer<typeof internalCrateFolderNameSchema>;

const testFileNameExpression = /^[A-Za-z0-9_][-A-Za-z0-9_.]*$/u;

// A file of tests/ without its ending, as a person types it: volume for tests/volume.rt and for tests/volume/main.rt.
// It starts with no hyphen, so it is never an option.
export const testFileNameSchema = z.string()
  .max(TEST_FILE_NAME_MAX_LENGTH)
  .regex(testFileNameExpression)
  .brand<'TestFileName'>();

export type TestFileName = z.infer<typeof testFileNameSchema>;

const scriptNameExpression = /^[A-Za-z0-9][-A-Za-z0-9_.:]*$/u;

// A script of rattlebell.json, as a person types it: dev or docs:build. It starts with no hyphen, so it is never an
// option.
export const scriptNameSchema = z.string()
  .max(SCRIPT_NAME_MAX_LENGTH)
  .regex(scriptNameExpression)
  .brand<'ScriptName'>();

export type ScriptName = z.infer<typeof scriptNameSchema>;

// Only for a text packageNameSchema refused: it names the fault and decides nothing.
const findPackageNameFault = (refusedText: string): PackageNameFault =>
{
  if (refusedText !== refusedText.toLowerCase())
  {
    return 'upper-case';
  }

  if (!packageNameGrammarExpression.test(refusedText))
  {
    return 'grammar';
  }

  const { scope, local } = splitPackageScope(refusedText);

  // A scoped name of the right grammar is refused for a length alone.
  if (scope !== null || local.length > PACKAGE_LOCAL_NAME_MAX_LENGTH)
  {
    return 'too-long';
  }

  return leadingDigitExpression.test(local) ? 'leading-digit' : 'reserved';
};

const buildPackageNameError = (text: string, fault: PackageNameFault): BellError =>
{
  return {
    code: 'invalid-package-name',
    message: `The package name "${text}" ${packageNameFaultMessages[fault]}.`,
    fix: PACKAGE_NAME_FIX,
  };
};

// A GitHub login in lower case, each hyphen as an underscore.
export const scopeSchema = z.string().max(SCOPE_MAX_LENGTH).regex(flatCrateNameExpression).brand<'Scope'>();

export type Scope = z.infer<typeof scopeSchema>;

// A crate of the library of a Rattle toolchain, such as core or std; a newer toolchain may add crates.
export const libraryCrateNameSchema = z.string().regex(flatCrateNameExpression).brand<'LibraryCrateName'>();

export type LibraryCrateName = z.infer<typeof libraryCrateNameSchema>;

// Whether every Rattle build brings the crate itself, so no package has its name.
export const isLibraryCrateName = (text: string): boolean =>
{
  return rattleLibraryCrateNames.includes(text);
};

// The name of the crate: a flat name, or scope__name for the package shown as @scope/name.
export const packageNameSchema = z.string()
  .regex(packageNameExpression, 'not a package name')
  .brand<'PackageName'>();

export type PackageName = z.infer<typeof packageNameSchema>;

// cargo-rattle refuses these crate names on every host. An old document, record or lockfile can still name one.
export const isWindowsDeviceName = (name: PackageName): boolean =>
{
  return /^(?:con|prn|aux|nul|com\d|lpt\d)$/u.test(name);
};

export const findNewCrateNameError = (name: PackageName): BellError | null =>
{
  return isWindowsDeviceName(name)
    ? {
      code: 'invalid-package-name',
      message: `The compiler refuses the crate name "${name}" because it names a device on Windows.`,
      fix: `Choose another name, such as ${name}_tools, or put the package in your scope, such as @acme/${name}.`,
    }
    : null;
};

export type PackageAtVersion = {
  name: PackageName;
  version: Version;
};

const internalCrateNamePartsSchema = z.tuple([packageNameSchema, internalCrateFolderNameSchema]);

type InternalCrateNameParts = {
  packageName: PackageName;
  folderName: InternalCrateFolderName;
};

// The name of an internal crate for the compiler: acme__http___codec for crates/codec of acme__http.
export const internalCrateNameSchema = z.string()
  .max(CRATE_NAME_READ_MAX_LENGTH)
  .refine(
    (text) => internalCrateNamePartsSchema.safeParse(text.split(INTERNAL_CRATE_SEPARATOR)).success,
    'not the name of an internal crate',
  )
  .brand<'InternalCrateName'>();

export type InternalCrateName = z.infer<typeof internalCrateNameSchema>;

export const crateNameSchema = z.union([packageNameSchema, internalCrateNameSchema]);

export type CrateName = z.infer<typeof crateNameSchema>;

// A text and no InternalCrateName yet, since it can be longer than any crate name.
export const buildInternalCrateName = (parts: InternalCrateNameParts): string =>
{
  return `${parts.packageName}${INTERNAL_CRATE_SEPARATOR}${parts.folderName}`;
};

export const splitInternalCrateName = (name: InternalCrateName): InternalCrateNameParts =>
{
  const [packageName, folderName] = internalCrateNamePartsSchema.parse(name.split(INTERNAL_CRATE_SEPARATOR));

  return { packageName: packageName, folderName: folderName };
};

// Whether the crate is the main one of the package or an internal one.
export const isCrateOfPackage = (crateName: CrateName, packageName: PackageName): boolean =>
{
  return crateName === packageName || crateName.startsWith(`${packageName}${INTERNAL_CRATE_SEPARATOR}`);
};

// The program of a package whose root is one: http for acme__http.
export const getRootProgramName = (packageName: PackageName): ProgramName =>
{
  return programNameSchema.parse(removePackageScope(packageName));
};

export const listPackageNames = (record: Record<PackageName, unknown>): PackageName[] =>
{
  // Object.keys widens the branded keys of the record to string; the record itself declares them.
  return Object.keys(record) as PackageName[];
};

export const listPackageEntries = <TValue>(record: Record<PackageName, TValue>): [PackageName, TValue][] =>
{
  // Object.entries widens the branded keys of the record to string; the record itself declares them.
  return Object.entries(record) as [PackageName, TValue][];
};

export const listSortedPackageEntries = <TValue>(record: Record<PackageName, TValue>): [PackageName, TValue][] =>
{
  return listPackageEntries(record).toSorted((left, right) => compareCodeUnits(left[0], right[0]));
};

// The same record with its keys by code unit, so every machine writes the same bytes of it.
export const sortPackageEntries = <TValue>(record: Record<PackageName, TValue>): Record<PackageName, TValue> =>
{
  return Object.fromEntries(listSortedPackageEntries(record));
};

export const listSortedPackageNames = (record: Record<PackageName, unknown>): PackageName[] =>
{
  return listPackageNames(record).toSorted(compareCodeUnits);
};

// A parsed record inherits Object.prototype, and a package or a script may be named constructor: only an own key is an
// entry. The record alone decides the brand of the key.
export const findOwnEntry = <TKey extends string, TValue>(
  record: Record<TKey, TValue>,
  key: NoInfer<TKey>,
): TValue | null =>
{
  return Object.hasOwn(record, key) ? (record[key] ?? null) : null;
};

// The base itself, else the first of base_1, base_2, … that no taken name bears.
export const findFreeCrateName = (base: string, takenNames: ReadonlySet<string>): string =>
{
  let candidate = base;

  for (let suffix = 1; takenNames.has(candidate); suffix += 1)
  {
    candidate = `${base}_${suffix}`;
  }

  return candidate;
};

export const parsePackageName = (text: string): BellResult<PackageName> =>
{
  const name = packageNameSchema.safeParse(text);

  if (!name.success)
  {
    return { success: false, error: buildPackageNameError(text, findPackageNameFault(text)) };
  }

  return { success: true, value: name.data };
};

// Takes @scope/name as well as the name of the crate.
export const parsePackageDisplayName = (text: string): BellResult<PackageName> =>
{
  if (!text.startsWith('@'))
  {
    return parsePackageName(text);
  }

  const [scope, local, ...rest] = text.slice(1).split('/');

  if (scope === undefined || local === undefined || rest.length > 0)
  {
    return { success: false, error: buildPackageNameError(text, 'grammar') };
  }

  return parsePackageName(`${scope}${SCOPE_SEPARATOR}${local}`);
};

// Maps a query typed as a display name or in upper case onto the start of a crate name, which listPackages matches.
export const toPackageNamePrefix = (query: string): string =>
{
  const lowered = query.trim().toLowerCase();
  const crateForm = lowered.startsWith('@') ? lowered.slice(1).replace('/', SCOPE_SEPARATOR) : lowered;

  return crateForm.replaceAll('-', '_');
};

export const formatPackageDisplayName = (name: PackageName): string =>
{
  const { scope, local } = splitPackageScope(name);

  return scope === null ? name : `@${scope}/${local}`;
};

export const formatPackageDisplayNames = (names: PackageName[]): string =>
{
  return names.map((name) => formatPackageDisplayName(name)).join(', ');
};

export const formatPackageVersionDisplayName = (name: PackageName, version: Version): string =>
{
  return `${formatPackageDisplayName(name)} ${version}`;
};

export const getPackageScope = (name: PackageName): Scope | null =>
{
  const { scope } = splitPackageScope(name);

  return scope === null ? null : scopeSchema.parse(scope);
};

// null for a login that cannot start a crate name, such as one that starts with a digit.
export const githubLoginToScope = (githubLogin: string): Scope | null =>
{
  const parsed = scopeSchema.safeParse(githubLogin.toLowerCase().replaceAll('-', '_'));

  return parsed.success ? parsed.data : null;
};

// The scope a trusted publisher of a name nobody published yet acts for: the one in the name, and for a flat name the
// one of the owner of the repository. null for a flat name whose owner has a login no scope spells.
export const getUnpublishedPackageScope = (name: PackageName, repositoryOwnerLogin: string): Scope | null =>
{
  return getPackageScope(name) ?? githubLoginToScope(repositoryOwnerLogin);
};
