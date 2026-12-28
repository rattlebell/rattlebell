import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { rootFilePathsByKind } from '@rattlebell/contract/rattle-manifest';
import { z } from 'zod';

import type { ResolvedLabel } from './bazel-labels.ts';
import type { BazelModule } from './bazel-module.ts';
import type {
  ForeignFile,
  ForeignFiles,
  ForeignKey,
  ForeignPackage,
  ForeignRoot,
  ForeignUnreadPart,
  ImportDecision,
} from './foreign-package.ts';
import type { RattleryDependency, RattleryPackage } from './rattlery.ts';
import type { StarlarkCall, StarlarkCalls } from './starlark-calls.ts';

import { quoteShortLine } from '../resolve/foreign-text.ts';
import { callToForeignKey, linesToUnreadParts, listArgumentKeys, listUnreadArguments } from './bazel-calls.ts';
import { parseBazelLabel, resolveBazelLabel, resolveModuleCrate } from './bazel-labels.ts';
import { listModuleKeys, readBazelModule } from './bazel-module.ts';
import { findForeignFile, parseForeignValue } from './foreign-documents.ts';
import { buildNoCrateHereError } from './foreign-folders.ts';
import { takeFirstStatement } from './foreign-keys.ts';
import { formatCrateList, listOtherNames } from './foreign-names.ts';
import { buildInvalidForeignManifestError } from './foreign-package.ts';
import { readRattleToml } from './rattle-toml.ts';
import {
  buildAddressRepositoryUrl,
  getAddressCrateName,
  listAddressModuleNames,
  RATTLERY_MANIFEST_FILE_NAME,
  readRattlery,
} from './rattlery.ts';
import { readStarlarkCalls } from './starlark-calls.ts';

// Bazel reads the first one where both stand.
export const buildFileNames = ['BUILD.bazel', 'BUILD'] as const;

// The file of the rules of Rattle, below the name a project gives their repository.
const RULES_LABEL_END = '//bazel:rules.bzl';

const rootKindByRule = { rattle_library: 'library', rattle_binary: 'program' } as const;

type RuleName = keyof typeof rootKindByRule;

// They name rules and files of the build and state nothing of the package.
const buildOnlyCallNames = ['load', 'exports_files'];

const targetArgumentsSchema = z.object({
  name: z.string().optional(),
  deps: z.array(z.string()).default([]),
  root: z.string().optional(),
});

type BuildTarget = {
  ruleName: RuleName;
  crateName: string;
  call: StarlarkCall;
};

// The part of the package its BUILD file states, or for a package without one what its address gives.
type BuildFacts = {
  crateName: string;
  root: ForeignRoot;
  resolvedLabels: ResolvedLabel[];
  otherCrateNames: string[];
  foreignKeys: ForeignKey[];
  unreadParts: ForeignUnreadPart[];
  decisions: ImportDecision[];
};

const isRuleName = (text: unknown): text is RuleName =>
{
  return typeof text === 'string' && Object.hasOwn(rootKindByRule, text);
};

// The rules by the name the file calls them with.
const collectLoadedRules = (calls: StarlarkCall[]): ReadonlyMap<string, RuleName> =>
{
  const rules = new Map<string, RuleName>();

  for (const call of calls)
  {
    const [label, ...names] = call.positionalValues;

    if (call.name === 'load' && typeof label === 'string' && label.endsWith(RULES_LABEL_END))
    {
      for (const [name, ruleName] of [...names.map((name) => [name, name]), ...Object.entries(call.namedValues)])
      {
        if (typeof name === 'string' && isRuleName(ruleName))
        {
          rules.set(name, ruleName);
        }
      }
    }
  }

  return rules;
};

const collectTargets = (file: ForeignFile, calls: StarlarkCall[]): BellResult<BuildTarget[]> =>
{
  const rules = collectLoadedRules(calls);
  const targets: BuildTarget[] = [];

  for (const call of calls)
  {
    const ruleName = rules.get(call.name);
    const name = Object.hasOwn(call.namedValues, 'name') ? call.namedValues['name'] : call.positionalValues[0];

    if (ruleName !== undefined && typeof name !== 'string')
    {
      return {
        success: false,
        error: buildInvalidForeignManifestError({
          file: file.path,
          problem: `the ${ruleName} on line ${call.line} has no name bell can read`,
          fix: `Write its name as a plain text in ${file.path}, then run the command again.`,
        }),
      };
    }

    if (ruleName !== undefined && typeof name === 'string')
    {
      targets.push({ ruleName: ruleName, crateName: name, call: call });
    }
  }

  return { success: true, value: targets };
};

const buildNoTargetError = (file: ForeignFile): BellError =>
{
  return buildInvalidForeignManifestError({
    file: file.path,
    problem: `it holds no rattle_library and no rattle_binary of ${RULES_LABEL_END.slice(2)} that bell can read`,
    fix: 'Run the command in the folder whose BUILD.bazel holds the crate.',
  });
};

// The one library, or without a library the one program.
const pickTarget = (file: ForeignFile, targets: BuildTarget[]): BellResult<BuildTarget> =>
{
  const libraries = targets.filter((target) => target.ruleName === 'rattle_library');
  const candidates = libraries.length > 0 ? libraries : targets;
  const [target] = candidates;

  if (target === undefined)
  {
    return { success: false, error: buildNoTargetError(file) };
  }

  if (candidates.length > 1)
  {
    return {
      success: false,
      error: buildInvalidForeignManifestError({
        file: file.path,
        problem: `it holds several targets of ${target.ruleName}, which are ${
          formatCrateList(candidates.map((candidate) => quoteShortLine(candidate.crateName)))
        }, and a rattlebell.json holds one crate`,
        fix: 'Move each of them into a folder with a BUILD.bazel of its own, then run the command there.',
      }),
    };
  }

  return { success: true, value: target };
};

type DependencyPlaces = {
  packagePath: string | null;
  module: BazelModule | null;
  rattleryDependencyByModule: ReadonlyMap<string, RattleryDependency>;
};

const findNamedRoot = (rootText: string | undefined, packagePath: string | null): ForeignRoot | null =>
{
  if (rootText === undefined)
  {
    return null;
  }

  const label = parseBazelLabel(rootText);
  const isInPackage = label.repositoryName === null
    && (label.packagePath === null || label.packagePath === packagePath);

  return isInPackage ? { kind: 'named', path: label.targetName } : null;
};

const readBuildFacts = (params: {
  file: ForeignFile;
  build: StarlarkCalls;
  places: DependencyPlaces;
}): BellResult<BuildFacts> =>
{
  const { file, build, places } = params;
  const targets = collectTargets(file, build.calls);

  if (!targets.success)
  {
    return targets;
  }

  const target = pickTarget(file, targets.value);

  if (!target.success)
  {
    return target;
  }

  const { call, crateName, ruleName } = target.value;
  const values = parseForeignValue({ file: file, input: call.namedValues, schema: targetArgumentsSchema });

  if (!values.success)
  {
    return values;
  }

  const { root: rootText, ...takenValues } = values.value;
  const root = findNamedRoot(rootText, places.packagePath);
  const targetCalls = new Set(targets.value.map((other) => other.call));
  const otherCalls = build.calls.filter((other) => !targetCalls.has(other) && !buildOnlyCallNames.includes(other.name));
  const unreadDeps = call.unreadArguments.find((argument) => argument.key === 'deps');

  return {
    success: true,
    value: {
      crateName: crateName,
      root: root ?? { kind: 'sought', paths: rootFilePathsByKind[rootKindByRule[ruleName]] },
      resolvedLabels: values.value.deps.map((text) => resolveBazelLabel({ text: text, ...places })),
      otherCrateNames: targets.value.filter((other) => other !== target.value).map((other) => other.crateName),
      foreignKeys: [
        ...listArgumentKeys({
          file: file,
          call: call,
          ruleName: ruleName,
          // A root outside of the package is left to the user.
          takenValues: root === null ? takenValues : values.value,
        }),
        ...otherCalls.flatMap((other) =>
        {
          return other.name === 'package'
            ? listArgumentKeys({ file: file, call: other, ruleName: other.name, takenValues: {} })
            : [callToForeignKey(file, other)];
        }),
      ],
      unreadParts: [
        ...linesToUnreadParts(file, build.unreadLines),
        ...[call, ...otherCalls].flatMap((readCall) => listUnreadArguments(file, readCall)),
      ],
      decisions: unreadDeps === undefined ? [] : [{
        key: 'dependencies',
        text: `Bazel alone evaluates the deps of ${
          quoteShortLine(crateName)
        } on line ${unreadDeps.line} of ${file.path}, so add each of its crates yourself`,
      }],
    },
  };
};

const readAddressFacts = (params: {
  file: ForeignFile;
  rattlery: RattleryPackage;
  module: BazelModule | null;
}): BellResult<BuildFacts> =>
{
  const { address, dependencies } = params.rattlery;

  if (address === null)
  {
    return {
      success: false,
      error: buildInvalidForeignManifestError({
        file: params.file.path,
        problem: 'it has no name, and no BUILD.bazel beside it names a crate',
        fix: `Add the address of the package as its name to ${params.file.path}, then run the command again.`,
      }),
    };
  }

  const crateName = getAddressCrateName(address);

  return {
    success: true,
    value: {
      crateName: crateName,
      root: { kind: 'sought', paths: rootFilePathsByKind.library },
      resolvedLabels: dependencies.map((dependency) =>
      {
        const [moduleName = ''] = listAddressModuleNames(dependency.address);

        return resolveModuleCrate({
          crateName: getAddressCrateName(dependency.address),
          moduleName: moduleName,
          packagePath: '',
          moduleDependency: params.module?.dependencyByRepository.get(moduleName) ?? null,
          module: params.module,
          rattleryDependency: dependency,
          otherSource: { kind: 'unnamed' },
        });
      }),
      otherCrateNames: [],
      foreignKeys: [],
      unreadParts: [],
      decisions: [{
        key: 'name',
        text: `No BUILD.bazel names the crate, so ${quoteShortLine(crateName)} is the last part of the address ${
          quoteShortLine(address)
        }`,
      }],
    },
  };
};

const listRepositoryDecisions = (address: string | null, repositoryUrl: string | null): ImportDecision[] =>
{
  return address === null || repositoryUrl === null ? [] : [{
    key: 'repository',
    text: `${quoteShortLine(repositoryUrl)} comes from the address ${quoteShortLine(address)} of Rattlery`,
  }];
};

export const readBazelPackage = (files: ForeignFiles): BellResult<ForeignPackage> =>
{
  const [namedFile] = files;
  const rattlery = readRattlery(files);

  if (!rattlery.success)
  {
    return rattlery;
  }

  const rattleToml = readRattleToml(files);

  if (!rattleToml.success)
  {
    return rattleToml;
  }

  const module = readBazelModule(files);

  if (!module.success)
  {
    return module;
  }

  const [buildFile = null] = buildFileNames
    .map((fileName) => findForeignFile(files, fileName))
    .filter((file) => file !== null);
  const facts = buildFile === null
    ? readAddressFacts({ file: namedFile, rattlery: rattlery.value, module: module.value })
    : readBuildFacts({
      file: buildFile,
      build: readStarlarkCalls(buildFile.text),
      places: {
        packagePath: module.value?.file.currentFolderPath ?? null,
        module: module.value,
        rattleryDependencyByModule: new Map(
          rattlery.value.dependencies.flatMap((dependency) =>
          {
            return listAddressModuleNames(dependency.address).map((name) => [name, dependency]);
          }),
        ),
      },
    });

  if (!facts.success)
  {
    return facts;
  }

  const { crateName, resolvedLabels } = facts.value;

  if (namedFile.currentFolderPath !== '')
  {
    return { success: false, error: buildNoCrateHereError(namedFile, [{ crateName: crateName, folderPath: '' }]) };
  }

  const statements = rattleToml.value.statements;
  const version = takeFirstStatement('version', [
    rattlery.value.version,
    { file: module.value?.file.path ?? '', key: 'module.version', value: module.value?.version ?? null },
    statements.version,
  ]);
  const description = takeFirstStatement('description', [rattlery.value.description, statements.description]);
  const license = takeFirstStatement('license', [rattlery.value.license, statements.license]);
  const { address } = rattlery.value;
  const addressUrl = address === null ? null : buildAddressRepositoryUrl(address);
  const crates = resolvedLabels.filter((label) => label.kind === 'crate');
  const libraries = resolvedLabels.filter((label) => label.kind === 'library');
  const usedRattleryDependencies = new Set(crates.map((crate) => crate.rattleryDependency));

  return {
    success: true,
    value: {
      tool: findForeignFile(files, RATTLERY_MANIFEST_FILE_NAME) === null ? 'bazel' : 'rattlery',
      crateName: crateName,
      version: version.value,
      description: description.value,
      license: license.value,
      repository: statements.repository.value ?? addressUrl,
      readme: null,
      keywords: rattlery.value.keywords,
      root: facts.value.root,
      dependencies: crates.map((crate) => crate.dependency),
      libraryCrateNames: [...new Set(libraries.map((library) => library.crateName))],
      otherCrates: facts.value.otherCrateNames.map((name) =>
      {
        return { crateName: name, folder: { file: buildFile?.path ?? namedFile.path, path: '' } };
      }),
      foreignKeys: [
        ...facts.value.foreignKeys,
        ...rattlery.value.foreignKeys,
        ...rattlery.value.dependencies
          .filter((dependency) => !usedRattleryDependencies.has(dependency))
          .flatMap((dependency) => dependency.entryKeys),
        ...listOtherNames(crateName, [statements.name]),
        ...version.overruledKeys,
        ...description.overruledKeys,
        ...license.overruledKeys,
        ...rattleToml.value.foreignKeys,
        ...(module.value === null ? [] : listModuleKeys({
          module: module.value,
          crateName: crateName,
          takenCalls: crates.flatMap((crate) => crate.takenCalls),
        })),
      ],
      unreadParts: [...facts.value.unreadParts, ...(module.value?.unreadParts ?? [])],
      decisions: [
        ...facts.value.decisions,
        ...(statements.repository.value === null ? listRepositoryDecisions(address, addressUrl) : []),
      ],
    },
  };
};
