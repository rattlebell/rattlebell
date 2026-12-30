import type { BellResult } from '@rattlebell/contract/errors';

import { quoteShortLine } from '@rattlebell/contract/foreign-text';
import { listCrateRootFilePaths } from '@rattlebell/proof-system/source-folders';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import { z } from 'zod';

import type { KeyStatement } from '../foreign/keys.ts';
import type {
  ForeignDependency,
  ForeignFile,
  ForeignFiles,
  ForeignKey,
  ForeignPackage,
  ForeignRoot,
  ForeignUnreadPart,
  ImportDecision,
} from '../foreign/package.ts';
import type { RattleryDependency, RattleryPackage } from '../rattlery.ts';
import type { ResolvedLabel } from './labels.ts';
import type { BazelModule } from './module.ts';
import type { StarlarkCall, StarlarkCalls } from './starlark-calls.ts';

import { findForeignFile, parseForeignValue } from '../foreign/documents.ts';
import { refuseNoCrateHere } from '../foreign/folders.ts';
import { listLackedDependencyDecisions } from '../foreign/further-crates.ts';
import { takeFirstStatement } from '../foreign/keys.ts';
import { listOtherNames } from '../foreign/names.ts';
import { refuseForeignManifest } from '../foreign/package.ts';
import { readRattleToml } from '../rattle-toml.ts';
import {
  buildAddressRepositoryUrl,
  getAddressCrateName,
  listAddressModuleNames,
  RATTLERY_MANIFEST_FILE_NAME,
  readRattlery,
} from '../rattlery.ts';
import { callToForeignKey, linesToUnreadParts, listArgumentKeys, listUnreadArguments } from './calls.ts';
import { parseBazelLabel, resolveBazelLabel, resolveModuleCrate } from './labels.ts';
import { listModuleKeys, readBazelModule } from './module.ts';
import { readStarlarkCalls } from './starlark-calls.ts';

// Bazel reads the first one where both stand.
export const buildFileNames = ['BUILD.bazel', 'BUILD'] as const;

// The file of the rules of Rattle, below the name a project gives their repository.
const RULES_LABEL_END = '//bazel:rules.bzl';

const crateKindByRule = { rattle_library: 'library', rattle_binary: 'program' } as const;

type RuleName = keyof typeof crateKindByRule;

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
  return typeof text === 'string' && Object.hasOwn(crateKindByRule, text);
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
      return refuseForeignManifest({
        file: file.path,
        problem: `the ${ruleName} on line ${call.line} has no name bell can read`,
        fix: `Write its name as a plain text in ${file.path}, then run the command again.`,
      });
    }

    if (ruleName !== undefined && typeof name === 'string')
    {
      targets.push({ ruleName: ruleName, crateName: name, call: call });
    }
  }

  return { success: true, value: targets };
};

// The one library, or without a library the one program.
const pickTarget = (file: ForeignFile, targets: BuildTarget[]): BellResult<BuildTarget> =>
{
  const libraries = targets.filter((target) => target.ruleName === 'rattle_library');
  const candidates = libraries.length > 0 ? libraries : targets;
  const [target] = candidates;

  if (target === undefined)
  {
    return refuseForeignManifest({
      file: file.path,
      problem: `it holds no rattle_library and no rattle_binary of ${RULES_LABEL_END.slice(2)} that bell can read`,
      fix: 'Run the command in the folder whose BUILD.bazel holds the crate.',
    });
  }

  if (candidates.length > 1)
  {
    return refuseForeignManifest({
      file: file.path,
      problem: `it holds several targets of ${target.ruleName}, which are ${
        formatShortList(candidates.map((candidate) => quoteShortLine(candidate.crateName)))
      }, and a rattlebell.json holds one crate`,
      fix: 'Move each of them into a folder with a BUILD.bazel of its own, then run the command there.',
    });
  }

  return { success: true, value: target };
};

type DependencyPlaces = {
  packagePath: string | null;
  module: BazelModule | null;
  rattleryDependencyByModule: ReadonlyMap<string, RattleryDependency>;
};

const findNamedRoot = (rootText: string | null, packagePath: string | null): ForeignRoot | null =>
{
  if (rootText === null)
  {
    return null;
  }

  const label = parseBazelLabel(rootText);
  const isInPackage = label.repositoryName === null
    && (label.packagePath === null || label.packagePath === packagePath);

  return isInPackage ? { kind: 'named', path: label.targetName } : null;
};

type ReadTarget = BuildTarget & {
  // The arguments bell reads of every target, which leaves out its root.
  takenValues: Record<string, unknown>;
  rootText: string | null;
  resolvedLabels: ResolvedLabel[];
};

const readTarget = (params: {
  file: ForeignFile;
  target: BuildTarget;
  places: DependencyPlaces;
}): BellResult<ReadTarget> =>
{
  const values = parseForeignValue({
    file: params.file,
    input: params.target.call.namedValues,
    schema: targetArgumentsSchema,
  });

  if (!values.success)
  {
    return values;
  }

  const { root: rootText, ...takenValues } = values.value;

  return {
    success: true,
    value: {
      ...params.target,
      takenValues: takenValues,
      rootText: rootText ?? null,
      resolvedLabels: takenValues.deps.map((text) => resolveBazelLabel({ text: text, ...params.places })),
    },
  };
};

const listCrateDependencies = (resolvedLabels: ResolvedLabel[]): ForeignDependency[] =>
{
  return resolvedLabels.filter((label) => label.kind === 'crate').map((crate) => crate.dependency);
};

const listUnreadDepsDecisions = (file: ForeignFile, target: BuildTarget): ImportDecision[] =>
{
  const unreadDeps = target.call.unreadArguments.find((argument) => argument.key === 'deps');

  return unreadDeps === undefined ? [] : [{
    key: 'dependencies',
    text: `Bazel alone evaluates the deps of ${
      quoteShortLine(target.crateName)
    } on line ${unreadDeps.line} of ${file.path}, so add each of its crates yourself`,
  }];
};

const readBuildFacts = (params: {
  file: ForeignFile;
  build: StarlarkCalls;
  places: DependencyPlaces;
}): BellResult<BuildFacts> =>
{
  const targets = collectTargets(params.file, params.build.calls);

  if (!targets.success)
  {
    return targets;
  }

  const pickedTarget = pickTarget(params.file, targets.value);

  if (!pickedTarget.success)
  {
    return pickedTarget;
  }

  const target = readTarget({ file: params.file, target: pickedTarget.value, places: params.places });

  if (!target.success)
  {
    return target;
  }

  const furtherTargetByCall = new Map<StarlarkCall, ReadTarget>();

  for (const other of targets.value.filter((candidate) => candidate !== pickedTarget.value))
  {
    const furtherTarget = readTarget({ file: params.file, target: other, places: params.places });

    if (!furtherTarget.success)
    {
      return furtherTarget;
    }

    furtherTargetByCall.set(other.call, furtherTarget.value);
  }

  const { call, crateName, resolvedLabels, rootText, ruleName, takenValues } = target.value;
  const root = findNamedRoot(rootText, params.places.packagePath);
  const otherCalls = params.build.calls.filter((other) =>
  {
    return other !== call && !buildOnlyCallNames.includes(other.name);
  });
  const furtherTargets = [...furtherTargetByCall.values()];
  const packageCrateNames = new Set(listCrateDependencies(resolvedLabels).map((dependency) => dependency.crateName));

  return {
    success: true,
    value: {
      crateName: crateName,
      root: root ?? { kind: 'sought', paths: listCrateRootFilePaths(crateKindByRule[ruleName]) },
      resolvedLabels: resolvedLabels,
      otherCrateNames: furtherTargets.map((other) => other.crateName),
      foreignKeys: [
        ...listArgumentKeys({
          file: params.file,
          call: call,
          ruleName: ruleName,
          // A root outside of the package is left to the user.
          takenValues: root === null ? takenValues : { ...takenValues, root: rootText },
        }),
        ...otherCalls.flatMap((other) =>
        {
          const furtherTarget = furtherTargetByCall.get(other);

          if (furtherTarget !== undefined)
          {
            return listArgumentKeys({
              file: params.file,
              call: other,
              ruleName: furtherTarget.ruleName,
              takenValues: furtherTarget.takenValues,
            });
          }

          return other.name === 'package'
            ? listArgumentKeys({ file: params.file, call: other, ruleName: other.name, takenValues: {} })
            : [callToForeignKey(params.file, other)];
        }),
      ],
      unreadParts: [
        ...linesToUnreadParts(params.file, params.build.unreadLines),
        ...[call, ...otherCalls].flatMap((readCall) => listUnreadArguments(params.file, readCall)),
      ],
      decisions: [
        ...listUnreadDepsDecisions(params.file, target.value),
        ...furtherTargets.flatMap((other) =>
        {
          return [
            ...listUnreadDepsDecisions(params.file, other),
            ...listLackedDependencyDecisions({
              crateName: other.crateName,
              dependencies: listCrateDependencies(other.resolvedLabels),
              packageCrateNames: packageCrateNames,
            }),
          ];
        }),
      ],
    },
  };
};

const readAddressFacts = (params: {
  file: ForeignFile;
  rattlery: RattleryPackage;
  module: BazelModule | null;
}): BellResult<BuildFacts> =>
{
  if (params.rattlery.address === null)
  {
    return refuseForeignManifest({
      file: params.file.path,
      problem: 'it has no name, and no BUILD.bazel beside it names a crate',
      fix: `Add the address of the package as its name to ${params.file.path}, then run the command again.`,
    });
  }

  const crateName = getAddressCrateName(params.rattlery.address);
  const moduleDependencies = [...(params.module?.dependencyByRepository.values() ?? [])];
  const moduleDependencyByName = new Map(
    moduleDependencies.map((moduleDependency) => [moduleDependency.moduleName, moduleDependency]),
  );

  return {
    success: true,
    value: {
      crateName: crateName,
      root: { kind: 'sought', paths: listCrateRootFilePaths('library') },
      resolvedLabels: params.rattlery.dependencies.map((dependency) =>
      {
        const moduleNames = listAddressModuleNames(dependency.address);
        const heldModuleName = moduleNames.find((name) =>
        {
          return moduleDependencyByName.has(name) || params.module?.overrideByModule.has(name) === true;
        });
        const moduleName = heldModuleName ?? moduleNames[0];

        return resolveModuleCrate({
          crateName: getAddressCrateName(dependency.address),
          moduleName: moduleName,
          packagePath: '',
          moduleDependency: moduleDependencyByName.get(moduleName) ?? null,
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
          quoteShortLine(params.rattlery.address)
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

// The name of rattlery.json, unless the repository or the name of the crate says the same.
const listUntakenRattleryNames = (params: {
  name: KeyStatement;
  addressUrl: string | null;
  repository: string | null;
  crateName: string;
}): ForeignKey[] =>
{
  if (params.addressUrl === null)
  {
    return listOtherNames(params.crateName, [params.name]);
  }

  return params.addressUrl === params.repository ? [] : [{ ...params.name, nearKey: 'repository' }];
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
    return refuseNoCrateHere(namedFile, [{ crateName: crateName, folderPath: '' }]);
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
  const repository = statements.repository.value ?? addressUrl;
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
      repository: repository,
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
        ...listUntakenRattleryNames({
          name: rattlery.value.name,
          addressUrl: addressUrl,
          repository: repository,
          crateName: crateName,
        }),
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
