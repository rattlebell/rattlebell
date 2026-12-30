import type {
  ContractsDocument,
  OfferedType,
  PublishedFinding,
  PublishedFunction,
  TypeUse,
} from '@rattlebell/contract/contracts-document';
import type { ScoredDimension } from '@rattlebell/contract/package-scores';

import type { ContractsOrigin, LoadedContracts } from '../loaded-contracts.ts';
import type { DocumentPath } from './narrow-document.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { formatCompilerText } from '@rattlebell/contract/compilers';
import { quoteForeignText } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';

import { formatWithoutModules, PATH_SEPARATOR } from '../rattle-paths.ts';
import { formatClause, formatTypeDeclaration, listDeclaredTypeUses } from './declaration-text.ts';
import { findFunctionHome, getModulePath } from './function-home.ts';
import { listDocumentPaths } from './narrow-document.ts';

export type DocsClause = {
  // As Rattle writes it, such as `ensures positive { result ≥ 1 }`.
  text: string;
  // What a reader has to know to read it rightly, such as that it is about raw memory; null for most.
  note: string | null;
};

export type DocsFinding = {
  state: 'proved' | 'refuted';
  text: string;
};

export type DocsEntry = {
  kind: DocumentPath['kind'];
  // Of its heading: 1 for a module, 2 for what stands in one, 3 for a function of a type or a trait.
  depth: 1 | 2 | 3;
  // No other entry of the kind has it: the compiler path of a function, the path of every other entry. A type of another
  // package can stand in several modules, so the path of the module stands before its own.
  key: string;
  // As a person names it.
  path: string;
  // Such as `impl Shape for Square`; null but for a function of an impl.
  implOf: string | null;
  // The signature of a function or the declaration of a type, of one or more lines, with the types it names; null where
  // the document has neither.
  code: { text: string; uses: TypeUse[]; } | null;
  // Such as `T: core::cmp::Ord`; empty where the code says all of them.
  bounds: string[];
  clauses: DocsClause[];
  // In words, such as `its source says it always ends`.
  marks: string[];
  findings: DocsFinding[];
  // The documentation comment as the source holds it, in Markdown of a stranger.
  comment: string | null;
};

// What every form of bell docs shows, in the order and in the words it shows it.
export type DocsPage = {
  title: string;
  // Below the title, a sentence each.
  lead: string[];
  // In reading order: each after the entry it belongs to.
  entries: DocsEntry[];
  // At the end, a sentence each: what the page does not say.
  notes: string[];
};

export type DocsPageSource = LoadedContracts & {
  // What the document was narrowed to; null for a whole one.
  path: string | null;
};

// What stands behind "Rattle proved that" and "Rattle refuted that", as docs/package-scores.md explains each.
const claimTexts: Record<ScoredDimension, string> = {
  'never-panics': 'it never panics',
  'terminates': 'it always ends',
  'every-input': 'it takes every input its types allow',
  'no-io': 'it does no IO',
  'no-effects': 'it leaves nothing behind but its result',
  'result-described': 'its contract says something about the result',
  'result-determined': 'its contract leaves one possible result for each input',
  'errors-determined': 'its contract says for which inputs it fails, and with which error',
  'mutation-determined': 'its contract says what each value it changes in place holds afterwards',
};

const buildDocsFinding = (finding: PublishedFinding): DocsFinding =>
{
  const claimText = claimTexts[finding.claim];

  switch (finding.state)
  {
    case 'proved':
      return { state: 'proved', text: `Rattle proved that ${claimText}.` };
    case 'refuted':
    {
      const values = finding.counterexample?.values ?? [];
      const valuesText = values.map((entry) => `${entry.name} = ${entry.value}`).join(', ');

      return {
        state: 'refuted',
        text: `Rattle refuted that ${claimText}${values.length === 0 ? '.' : `, such as for ${valuesText}`}`,
      };
    }
  }
};

const RAW_MEMORY_NOTE =
  'This is about the raw memory the function takes and gives back, so it states no fact about the arguments.';

// Each says what the source states. Only a finding says what Rattle proved.
const listFunctionMarks = (offered: PublishedFunction): string[] =>
{
  const marks = [
    { holds: !offered.isComplete, text: 'its contract is not whole, since a clause it inherits could not be read' },
    { holds: offered.isTotal, text: 'its source says it always ends' },
    { holds: offered.isPanicFree, text: 'its source says it never panics' },
    { holds: offered.isUnconfined, text: 'it may do any IO, and no clause says which' },
    { holds: offered.isAssumed, text: 'its contract is taken on trust, since its body is of another language' },
  ];

  return marks.filter((mark) => mark.holds).map((mark) => mark.text);
};

const formatImplStart = (offered: PublishedFunction): string | null =>
{
  if (offered.owner?.kind !== 'impl')
  {
    return null;
  }

  const typeText = formatWithoutModules(offered.owner.type);

  return offered.owner.trait === null
    ? `impl ${typeText}`
    : `impl ${formatWithoutModules(offered.owner.trait)} for ${typeText}`;
};

const buildFunctionEntry = (offered: PublishedFunction): DocsEntry =>
{
  const parameterTypes = offered.parameters.map((parameter) => parameter.type).filter((type) => type !== null);

  return {
    kind: 'function',
    depth: offered.owner === null ? 2 : 3,
    key: offered.compilerPath,
    path: offered.path,
    implOf: formatImplStart(offered),
    code: { text: offered.signature, uses: [...parameterTypes, offered.resultType] },
    bounds: offered.owner === null ? [] : offered.bounds,
    clauses: offered.clauses.map((clause) =>
    {
      return { text: formatClause(clause), note: clause.isAboutRawMemory ? RAW_MEMORY_NOTE : null };
    }),
    marks: listFunctionMarks(offered),
    findings: offered.findings.map(buildDocsFinding),
    comment: offered.docComment,
  };
};

// A type or a trait with the functions below it.
type DocsGroup = {
  key: string;
  path: string;
  // null for a trait, and for a type the document lists no declaration of.
  type: OfferedType | null;
  functions: PublishedFunction[];
};

type DocsModule = {
  path: string;
  functions: PublishedFunction[];
  // By key, in reading order.
  types: Map<string, DocsGroup>;
  traits: Map<string, DocsGroup>;
};

// A parent stands right before its children, so the separator orders before each letter of a name.
const toSortKey = (modulePath: string): string =>
{
  return modulePath.replaceAll(PATH_SEPARATOR, ' ');
};

const listModules = (document: ContractsDocument): DocsModule[] =>
{
  const modules = new Map<string, DocsModule>();
  const findModule = (path: string): DocsModule =>
  {
    return getOrBuildValue(modules, path, () => ({ path: path, functions: [], types: new Map(), traits: new Map() }));
  };

  for (const type of document.types)
  {
    getOrBuildValue(findModule(getModulePath(document.name, type.path)).types, type.path, () =>
    {
      return { key: type.path, path: type.path, type: type, functions: [] };
    });
  }

  for (const offered of document.functions)
  {
    const home = findFunctionHome(document.name, offered);
    const module = findModule(home.modulePath);

    switch (home.kind)
    {
      case 'module':
        module.functions.push(offered);
        break;
      case 'type':
      {
        const key = home.isOfPackage ? home.path : `${home.modulePath} ${home.path}`;

        getOrBuildValue(module.types, key, () => ({ key: key, path: home.path, type: null, functions: [] }))
          .functions.push(offered);
        break;
      }
      case 'trait':
        getOrBuildValue(module.traits, home.path, () =>
        {
          return { key: home.path, path: home.path, type: null, functions: [] };
        })
          .functions.push(offered);
        break;
    }
  }

  const isRoot = (module: DocsModule): boolean =>
  {
    return module.path === document.name;
  };

  return [...modules.values()].toSorted((left, right) =>
  {
    return Number(isRoot(right)) - Number(isRoot(left))
      || compareCodeUnits(toSortKey(left.path), toSortKey(right.path));
  });
};

const buildPlainEntry = (
  entry: Pick<DocsEntry, 'kind' | 'depth' | 'key' | 'path'> & Partial<Pick<DocsEntry, 'code' | 'marks' | 'comment'>>,
): DocsEntry =>
{
  return { implOf: null, code: null, bounds: [], clauses: [], marks: [], findings: [], comment: null, ...entry };
};

const buildTypeEntry = (group: DocsGroup, isNarrowed: boolean): DocsEntry =>
{
  const type = group.type;

  if (type === null)
  {
    const documentText = isNarrowed ? 'the document, narrowed to the path,' : 'the document';

    return buildPlainEntry({
      kind: 'type',
      depth: 2,
      key: group.key,
      path: group.path,
      marks: [`${documentText} lists no declaration of it`],
    });
  }

  return buildPlainEntry({
    kind: 'type',
    depth: 2,
    key: group.key,
    path: group.path,
    code: { text: formatTypeDeclaration(type), uses: listDeclaredTypeUses(type) },
    comment: type.docComment,
  });
};

const listModuleEntries = (module: DocsModule, isNarrowed: boolean): DocsEntry[] =>
{
  return [
    buildPlainEntry({ kind: 'module', depth: 1, key: module.path, path: module.path }),
    ...module.functions.map(buildFunctionEntry),
    ...[...module.types.values()].flatMap((group) =>
    {
      return [buildTypeEntry(group, isNarrowed), ...group.functions.map(buildFunctionEntry)];
    }),
    ...[...module.traits.values()].flatMap((group) =>
    {
      return [
        buildPlainEntry({ kind: 'trait', depth: 2, key: group.key, path: group.path }),
        ...group.functions.map(buildFunctionEntry),
      ];
    }),
  ];
};

export const buildOriginText = (origin: ContractsOrigin, compilerText: string): string =>
{
  switch (origin)
  {
    case 'registry':
      return `This comes from the registry, read from the sources with ${compilerText}.`;
    case 'version-build':
    case 'project-build':
      return `This was built on this machine from the sources with ${compilerText}.`;
  }
};

const listLead = (source: DocsPageSource): string[] =>
{
  const lead = [buildOriginText(source.origin, formatCompilerText(source.document.compiler))];
  const hasFunctions = source.document.functions.length > 0;

  if (source.path !== null)
  {
    lead.push(`It shows only what the path ${quoteForeignText(source.path)} names, with everything below it.`);
  }

  if (!hasFunctions)
  {
    // What a narrowed document lacks, the package can still offer.
    lead.push(
      source.path === null
        ? 'The package offers no function to another package, as a program does.'
        : 'No function stands below this path.',
    );
  }

  return lead;
};

const buildFindingsNote = (origin: ContractsOrigin): string =>
{
  switch (origin)
  {
    case 'registry':
      return 'A claim without a finding is open: Rattle proved neither the claim nor its opposite.';
    case 'version-build':
    case 'project-build':
      return 'Nobody was asked what Rattle proved, so no finding means "not asked" and not "not proved".';
  }
};

const UNLISTED_KINDS_NOTE =
  'The document lists no constant, static, type alias, trait, or macro, because the compiler does not report them.';

const listEntries = (document: ContractsDocument, isNarrowed: boolean): DocsEntry[] =>
{
  return listModules(document).flatMap((module) => listModuleEntries(module, isNarrowed));
};

type DocsSelection = Pick<DocsPageSource, 'origin' | 'path'> & Pick<ContractsDocument, 'name' | 'version' | 'compiler'>;

const describeSelection = (source: DocsPageSource): DocsSelection =>
{
  const { name, version, compiler } = source.document;

  return { origin: source.origin, path: source.path, name: name, version: version, compiler: compiler };
};

export type DocsListing = DocsSelection & { entries: DocumentPath[]; };

// Keep parents beside their children without preparing signatures, contracts or comments.
export const buildDocsListing = (source: DocsPageSource): DocsListing =>
{
  const entries = listDocumentPaths(source.document).toSorted((left, right) =>
  {
    return compareCodeUnits(toSortKey(left.path), toSortKey(right.path)) || compareCodeUnits(left.kind, right.kind);
  });

  return { ...describeSelection(source), entries: entries };
};

type ContractGap = Pick<PublishedFunction, 'path' | 'compilerPath' | 'place'> & {
  reason: 'no-clauses' | 'incomplete';
};

export type DocsCoverage = DocsSelection & {
  coverage: { total: number; withClauses: number; withoutClauses: number; incomplete: number; };
  gaps: ContractGap[];
  failOnMissing?: true;
};

export const buildDocsCoverage = (source: DocsPageSource, failOnMissing: boolean): DocsCoverage =>
{
  const { functions } = source.document;
  const coverage = { total: functions.length, withClauses: 0, withoutClauses: 0, incomplete: 0 };
  const gaps: ContractGap[] = [];

  for (const { path, compilerPath, place, isComplete, clauses } of functions)
  {
    // Unreadable inheritance makes the list partial, even if it happens to be empty.
    if (!isComplete)
    {
      coverage.incomplete++;
      gaps.push({ path: path, compilerPath: compilerPath, place: place, reason: 'incomplete' });
    }
    else if (clauses.length === 0)
    {
      coverage.withoutClauses++;
      gaps.push({ path: path, compilerPath: compilerPath, place: place, reason: 'no-clauses' });
    }
    else
    {
      coverage.withClauses++;
    }
  }

  return {
    ...describeSelection(source),
    coverage: coverage,
    gaps: gaps,
    ...(failOnMissing ? { failOnMissing: true } : {}),
  };
};

export const getDocsCoverageExitStatus = (result: DocsCoverage): 0 | 2 | 3 =>
{
  if (!result.failOnMissing)
  {
    return 0;
  }

  const { withoutClauses, incomplete, total } = result.coverage;

  if (withoutClauses > 0)
  {
    return 2;
  }

  return incomplete > 0 || total === 0 ? 3 : 0;
};

export const buildDocsPage = (source: DocsPageSource): DocsPage =>
{
  return {
    title: formatPackageVersionDisplayName(source.document.name, source.document.version),
    lead: listLead(source),
    entries: listEntries(source.document, source.path !== null),
    notes: [buildFindingsNote(source.origin), UNLISTED_KINDS_NOTE],
  };
};
