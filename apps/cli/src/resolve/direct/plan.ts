import type { PackageName } from '@rattlebell/contract/names';
import type { WorkspaceCrate } from '../workspace-plan.ts';
import type { DirectRecipe, LibraryCrate, LogicLibrary } from './recipe.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

type DirectStepName = 'interface' | 'bodies' | 'object' | 'contracts' | 'theorem' | 'typing' | 'verdict';

// One run of the compiler, as an action of the rules of Rattle runs it.
export type DirectStep = {
  // Unique in its plan.
  id: string;
  crateName: string;
  // The mnemonic of the action of Bazel, which names the proving step a refusal comes from.
  mnemonic: string;
  // Relative paths count from the workspace folder, so a diagnostic names a source as Bazel's does.
  arguments: string[];
  // The files the step has to leave behind; an exit with 0 that left one out is no success.
  outputPaths: string[];
  // The folder in which the prover caches beside its output. It trusts what lies there, so it has to start empty.
  cacheFolderPath: string | null;
  // The steps whose outputs it reads.
  neededStepIds: string[];
  reservedMegabytes: number;
};

// A crate of the project with the files of its copy in the workspace.
export type DirectCrate = {
  crate: WorkspaceCrate;
  // Relative to the folder of the crate, with forward slashes.
  filePaths: string[];
};

// Where a direct kit holds what every check reads, each relative to the folder of the kit. The recorded results unpack to
// the paths below bazel/ and library/ by themselves.
export const directKitPaths = {
  logicHashes: 'logic.hashes',
  linuxLogicHashes: 'linux_logic.hashes',
  checkedLogic: 'bazel/checked_logic',
  checkedLinuxLogic: 'bazel/checked_linux_logic',
  callTable: 'call_table/src',
} as const;

// The rules give a proving step at least this many threads.
const PROOF_THREADS = 12;

// Four fifths of what the rules say a step takes in a crate of 3,000 lines, which is what they reserve.
const reservedMegabytesByStep: Record<DirectStepName, number> = {
  interface: 250,
  bodies: 250,
  object: 250,
  contracts: 1520,
  theorem: 3520,
  typing: 880,
  verdict: 4000,
};

// The dependencies every crate of a project has beside its own, in the order the rules give them.
const PROJECT_CRATE_LIBRARY_NAMES = ['core', 'std'];

const buildMnemonic = (step: DirectStepName): string =>
{
  return `Rattle${step.charAt(0).toUpperCase()}${step.slice(1)}`;
};

// The files of one built crate, without their extensions.
const buildOutputStem = (folderPath: string, crateName: string): string =>
{
  return `${folderPath}/${crateName}/${crateName}`;
};

export const buildLibraryCrateStem = (kitFolderPath: string, crateName: string): string =>
{
  return buildOutputStem(`${kitFolderPath}/library`, crateName);
};

const buildPairs = (option: string, values: string[]): string[] =>
{
  return values.flatMap((value) => [option, value]);
};

type CompiledDependency = {
  stem: string;
  // Null for a crate of the direct kit, which stands before any step runs.
  crateName: string | null;
};

const buildCompileStep = (params: {
  step: 'interface' | 'bodies' | 'object';
  crateName: string;
  isLibraryCrate: boolean;
  id: string;
  outputPath: string;
  otherOutput: { option: string; path: string; } | null;
  arguments: string[];
  neededStepIds: string[];
}): DirectStep =>
{
  const other = params.otherOutput;

  return {
    id: params.id,
    crateName: params.crateName,
    mnemonic: buildMnemonic(params.step),
    arguments: [
      params.step,
      '--crate-name',
      params.crateName,
      ...(params.isLibraryCrate ? ['--library-crates', params.crateName] : []),
      '--threads',
      '1',
      '--output',
      params.outputPath,
      ...params.arguments,
    ],
    outputPaths: [params.outputPath, ...(other === null ? [] : [other.path])],
    cacheFolderPath: null,
    neededStepIds: params.neededStepIds,
    reservedMegabytes: reservedMegabytesByStep[params.step],
  };
};

const buildInterfaceStepId = (crateName: string): string => `${crateName}.interface`;
const buildBodiesStepId = (crateName: string): string => `${crateName}.bodies`;
const buildContractsStepId = (crateName: string): string => `${crateName}.contracts`;
const buildTypingStepId = (crateName: string): string => `${crateName}.typing`;

const buildDependencyInterfaceArguments = (dependencies: CompiledDependency[]): string[] =>
{
  return [
    ...buildPairs('--interface', dependencies.map((dependency) => `${dependency.stem}.rti`)),
    ...buildPairs('--codegen-interface', dependencies.map((dependency) => `${dependency.stem}.rtc`)),
  ];
};

const buildSourceSteps = (params: {
  crateName: string;
  isLibraryCrate: boolean;
  rootPath: string;
  stem: string;
  dependencies: CompiledDependency[];
}): { interfaceStep: DirectStep; bodiesStep: DirectStep; } =>
{
  const { crateName, isLibraryCrate, rootPath, stem } = params;
  const dependencyArguments = buildDependencyInterfaceArguments(params.dependencies);
  const neededStepIds = params.dependencies.flatMap((dependency) =>
  {
    return dependency.crateName === null ? [] : [buildInterfaceStepId(dependency.crateName)];
  });

  const buildStep = (step: 'interface' | 'bodies', id: string, outputPath: string, option: string, path: string) =>
  {
    return buildCompileStep({
      step: step,
      crateName: crateName,
      isLibraryCrate: isLibraryCrate,
      id: id,
      outputPath: outputPath,
      otherOutput: { option: option, path: path },
      arguments: [...dependencyArguments, option, path, rootPath],
      neededStepIds: neededStepIds,
    });
  };

  return {
    interfaceStep: buildStep(
      'interface',
      buildInterfaceStepId(crateName),
      `${stem}.rti`,
      '--codegen-output',
      `${stem}.rtc`,
    ),
    bodiesStep: buildStep('bodies', buildBodiesStepId(crateName), `${stem}.rtb`, '--export-output', `${stem}.rtg`),
  };
};

// The steps that compile the library crates of Rattle into a direct kit; the proof kit records their proofs, not these.
export const planLibraryCrates = (params: {
  recipe: DirectRecipe;
  treeFolderPath: string;
  kitFolderPath: string;
}): DirectStep[] =>
{
  return params.recipe.libraryCrates.flatMap((libraryCrate) =>
  {
    const steps = buildSourceSteps({
      crateName: libraryCrate.name,
      isLibraryCrate: true,
      rootPath: `${params.treeFolderPath}/library/${libraryCrate.name}/src/lib.rt`,
      stem: buildLibraryCrateStem(params.kitFolderPath, libraryCrate.name),
      dependencies: libraryCrate.dependencyNames.map((name) =>
      {
        return { stem: buildLibraryCrateStem(params.kitFolderPath, name), crateName: name };
      }),
    });

    return [steps.interfaceStep, steps.bodiesStep];
  });
};

type CrateAntt = {
  // specs/, lemmas/, and the proofs that give the members of impls: what the contracts read.
  specArguments: string[];
  proofArguments: string[];
};

const isImplsProofPath = (filePath: string): boolean =>
{
  return filePath === 'proofs/Impls.antt' || filePath.startsWith('proofs/Impls/');
};

const buildAnttFile = (crateFolderPath: string, name: string, filePath: string): string =>
{
  return `${name}=${crateFolderPath}/${filePath}`;
};

// The name a proof imports a file of specs/ or lemmas/ by; lemmas/ stands for specs/Lemmas/.
const buildSpecName = (filePath: string): string =>
{
  if (filePath.startsWith('lemmas/'))
  {
    return `Lemmas/${filePath.slice('lemmas/'.length)}`;
  }

  return filePath.startsWith('specs/') ? filePath.slice('specs/'.length) : `../${filePath}`;
};

const buildCrateAntt = (directCrate: DirectCrate, specOption: '--antt' | '--spec'): CrateAntt =>
{
  const folderPath = directCrate.crate.ownTarget.bazelPackage;
  const sortedPaths = directCrate.filePaths.toSorted(compareCodeUnits);
  const specPaths = sortedPaths.filter((path) => path.startsWith('specs/') || path.startsWith('lemmas/'));
  const proofPaths = sortedPaths.filter((path) => path.startsWith('proofs/'));
  const contractPaths = [...specPaths, ...proofPaths.filter(isImplsProofPath)];

  return {
    specArguments: buildPairs(
      specOption,
      contractPaths.map((path) => buildAnttFile(folderPath, buildSpecName(path), path)),
    ),
    proofArguments: buildPairs(
      '--antt',
      proofPaths.map((path) => buildAnttFile(folderPath, path.slice('proofs/'.length), path)),
    ),
  };
};

type PlanContext = {
  kitFolderPath: string;
  outputFolderPath: string;
  logicArguments: string[];
  linuxLogicArguments: string[];
  libraryNames: string[];
  crates: Map<string, DirectCrate>;
};

const buildLogicArguments = (params: {
  libraries: LogicLibrary[];
  treeFolderPath: string;
  kitFolderPath: string;
  hashesPath: string;
  checkedPath: string;
}): string[] =>
{
  const roots = params.libraries.map((library) =>
  {
    const folderPath = library.sourceFolderPath === null
      ? `${params.kitFolderPath}/${directKitPaths.callTable}`
      : `${params.treeFolderPath}/${library.sourceFolderPath}`;

    return `${library.name}=${folderPath}`;
  });

  return [
    '--logic-hashes',
    `${params.kitFolderPath}/${params.hashesPath}`,
    ...buildPairs('--logic', roots),
    '--checked-logic',
    `${params.kitFolderPath}/${params.checkedPath}`,
  ];
};

const buildProofStep = (params: {
  context: PlanContext;
  step: 'contracts' | 'theorem' | 'typing' | 'verdict';
  id: string;
  crateName: string;
  // The words after the name of the crate, such as --tests.
  crateArguments: string[];
  outputPath: string;
  besideOutputExtensions: string[];
  arguments: string[];
  neededStepIds: string[];
}): DirectStep =>
{
  return {
    id: params.id,
    crateName: params.crateName,
    mnemonic: buildMnemonic(params.step),
    arguments: [
      params.step,
      '--crate-name',
      params.crateName,
      ...params.crateArguments,
      '--output',
      params.outputPath,
      '--threads',
      String(PROOF_THREADS),
      ...(params.step === 'verdict' ? params.context.linuxLogicArguments : params.context.logicArguments),
      ...params.arguments,
    ],
    outputPaths: [
      params.outputPath,
      ...params.besideOutputExtensions.map((extension) => `${params.outputPath}.${extension}`),
    ],
    cacheFolderPath: `${params.outputPath}.cache`,
    neededStepIds: params.neededStepIds,
    reservedMegabytes: reservedMegabytesByStep[params.step],
  };
};

const getDirectCrate = (context: PlanContext, name: string): DirectCrate =>
{
  const directCrate = context.crates.get(name);

  if (directCrate === undefined)
  {
    throw new Error(`The crate ${name} stands in no plan of the direct check.`);
  }

  return directCrate;
};

const getStem = (context: PlanContext, name: string): string =>
{
  return context.libraryNames.includes(name)
    ? buildLibraryCrateStem(context.kitFolderPath, name)
    : buildOutputStem(context.outputFolderPath, name);
};

// The crates of the project below the crate, each after its dependencies.
const listProjectNamesBelow = (context: PlanContext, crate: WorkspaceCrate): string[] =>
{
  const names = new Set<string>();

  const addBelow = (above: WorkspaceCrate): void =>
  {
    for (const name of above.dependencyNames)
    {
      if (!names.has(name))
      {
        addBelow(getDirectCrate(context, name).crate);
        names.add(name);
      }
    }
  };

  addBelow(crate);

  return [...names];
};

const planCrate = (context: PlanContext, directCrate: DirectCrate): DirectStep[] =>
{
  const { crate } = directCrate;
  const name = crate.name;
  const stem = getStem(context, name);
  const rootPath = `${crate.ownTarget.bazelPackage}/${crate.rootPath}`;
  const isProgram = crate.kind === 'program';
  const namesBelow = listProjectNamesBelow(context, crate);

  const directNames = [...PROJECT_CRATE_LIBRARY_NAMES, ...crate.dependencyNames];
  const sourceSteps = buildSourceSteps({
    crateName: name,
    isLibraryCrate: false,
    rootPath: rootPath,
    stem: stem,
    dependencies: directNames.map((dependencyName) =>
    {
      return {
        stem: getStem(context, dependencyName),
        crateName: context.libraryNames.includes(dependencyName) ? null : dependencyName,
      };
    }),
  });

  const interfaceArguments = buildPairs(
    '--interface',
    directNames.map((dependencyName) => `${getStem(context, dependencyName)}.rti`),
  );
  const contractsArguments = buildPairs(
    '--contracts',
    [...context.libraryNames, ...crate.dependencyNames].map((below) => `${getStem(context, below)}.contracts`),
  );
  const contractsNeeds = [
    ...crate.dependencyNames.map(buildInterfaceStepId),
    ...crate.dependencyNames.map(buildContractsStepId),
  ];
  const sourceArguments = ['--untracked', rootPath];
  const { specArguments, proofArguments } = buildCrateAntt(directCrate, '--spec');

  const buildLoneTheorem = (id: string, crateArguments: string[], outputPath: string): DirectStep =>
  {
    return buildProofStep({
      context: context,
      step: 'theorem',
      id: id,
      crateName: name,
      crateArguments: crateArguments,
      outputPath: outputPath,
      besideOutputExtensions: [],
      arguments: [
        ...interfaceArguments,
        ...contractsArguments,
        ...proofArguments,
        ...specArguments,
        ...sourceArguments,
      ],
      neededStepIds: contractsNeeds,
    });
  };

  // The rules prove NAME.tests with each crate, the same crate with its #[test] functions, so a crate whose tests
  // break a contract is refused.
  const testsTheorem = buildLoneTheorem(`${name}.tests.theorem`, ['--tests'], `${stem}.tests.theorem`);

  if (isProgram)
  {
    const linkedNames = [...context.libraryNames, ...namesBelow, name];
    const theoremPaths = linkedNames.map((linkedName) =>
    {
      const isTyped = !context.libraryNames.includes(linkedName) && linkedName !== name;

      return `${getStem(context, linkedName)}.${isTyped ? 'typing' : 'theorem'}`;
    });

    return [
      sourceSteps.bodiesStep,
      buildLoneTheorem(`${name}.theorem`, [], `${stem}.theorem`),
      testsTheorem,
      buildProofStep({
        context: context,
        step: 'verdict',
        id: `${name}.verdict`,
        crateName: name,
        crateArguments: [],
        outputPath: `${stem}.verdict`,
        besideOutputExtensions: [],
        arguments: [
          ...buildPairs('--bodies', linkedNames.map((linkedName) => `${getStem(context, linkedName)}.rtb`)),
          ...theoremPaths,
        ],
        neededStepIds: [
          `${name}.theorem`,
          buildBodiesStepId(name),
          ...namesBelow.flatMap((below) => [buildTypingStepId(below), buildBodiesStepId(below)]),
        ],
      }),
    ];
  }

  return [
    sourceSteps.interfaceStep,
    sourceSteps.bodiesStep,
    // The rules build the machine code of a library with it, so a crate the compiler cannot compile is not accepted.
    buildCompileStep({
      step: 'object',
      crateName: name,
      isLibraryCrate: false,
      id: `${name}.baseline-object`,
      outputPath: `${stem}.rto`,
      otherOutput: null,
      arguments: [
        '--baseline',
        ...buildDependencyInterfaceArguments(directNames.map((dependencyName) =>
        {
          return { stem: getStem(context, dependencyName), crateName: null };
        })),
        rootPath,
      ],
      neededStepIds: crate.dependencyNames.map(buildInterfaceStepId),
    }),
    buildCompileStep({
      step: 'object',
      crateName: name,
      isLibraryCrate: false,
      id: `${name}.object`,
      outputPath: `${stem}.rts`,
      otherOutput: null,
      arguments: [
        `${stem}.rtb`,
        ...[...context.libraryNames, ...namesBelow].map((below) => `${getStem(context, below)}.rtg`),
      ],
      neededStepIds: [buildBodiesStepId(name), ...namesBelow.map(buildBodiesStepId)],
    }),
    buildProofStep({
      context: context,
      step: 'contracts',
      id: buildContractsStepId(name),
      crateName: name,
      crateArguments: ['--library-crates', context.libraryNames.join(',')],
      outputPath: `${stem}.contracts`,
      besideOutputExtensions: ['layouts', 'below', 'records'],
      arguments: [
        ...interfaceArguments,
        ...contractsArguments,
        ...buildCrateAntt(directCrate, '--antt').specArguments,
        ...sourceArguments,
      ],
      neededStepIds: contractsNeeds,
    }),
    buildProofStep({
      context: context,
      step: 'theorem',
      id: `${name}.theorem`,
      crateName: name,
      crateArguments: [],
      outputPath: `${stem}.theorem`,
      besideOutputExtensions: [],
      arguments: [
        ...interfaceArguments,
        ...contractsArguments,
        '--contracts',
        `${stem}.contracts`,
        ...proofArguments,
        ...sourceArguments,
      ],
      neededStepIds: [...contractsNeeds, buildContractsStepId(name)],
    }),
    testsTheorem,
    buildProofStep({
      context: context,
      step: 'typing',
      id: buildTypingStepId(name),
      crateName: name,
      crateArguments: [],
      outputPath: `${stem}.typing`,
      besideOutputExtensions: [],
      arguments: [
        ...buildPairs(
          '--contracts',
          [...context.libraryNames, ...namesBelow].map((below) => `${getStem(context, below)}.contracts`),
        ),
        `${stem}.theorem`,
      ],
      neededStepIds: [`${name}.theorem`, ...namesBelow.map(buildContractsStepId)],
    }),
  ];
};

// The steps of the crates, each after the steps it needs. The crates stand each after its dependencies, and each
// dependency of one stands among them.
export const planDirectSteps = (params: {
  recipe: DirectRecipe;
  crates: DirectCrate[];
  // Absolute, as the two below.
  treeFolderPath: string;
  kitFolderPath: string;
  outputFolderPath: string;
}): DirectStep[] =>
{
  const { treeFolderPath, kitFolderPath } = params;
  const context: PlanContext = {
    kitFolderPath: kitFolderPath,
    outputFolderPath: params.outputFolderPath,
    logicArguments: buildLogicArguments({
      libraries: params.recipe.logic,
      treeFolderPath: treeFolderPath,
      kitFolderPath: kitFolderPath,
      hashesPath: directKitPaths.logicHashes,
      checkedPath: directKitPaths.checkedLogic,
    }),
    linuxLogicArguments: buildLogicArguments({
      libraries: params.recipe.linuxLogic,
      treeFolderPath: treeFolderPath,
      kitFolderPath: kitFolderPath,
      hashesPath: directKitPaths.linuxLogicHashes,
      checkedPath: directKitPaths.checkedLinuxLogic,
    }),
    libraryNames: params.recipe.libraryCrates.map((libraryCrate: LibraryCrate) => libraryCrate.name),
    crates: new Map(params.crates.map((directCrate) => [directCrate.crate.name, directCrate])),
  };

  return params.crates.flatMap((directCrate) => planCrate(context, directCrate));
};

// A path every rule of Bazel's labels and globs takes as it stands.
const PLAIN_PATH_PATTERN = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;

// Bazel gives this package of the main repository a meaning of its own.
const REFUSED_CRATE_NAMES = ['external'];

// Why the direct route decides nothing about the crate, though the compiler might take it: Bazel refuses the target, or
// nobody has shown that both read the same files. Null when it may run.
export const findDirectDoubt = (
  directCrate: DirectCrate,
  // Every crate of the check.
  crates: WorkspaceCrate[],
  recipe: DirectRecipe,
): string | null =>
{
  const name: PackageName = directCrate.crate.name;

  if (recipe.libraryCrates.some((libraryCrate) => libraryCrate.name === name))
  {
    return `a library crate of Rattle is also named ${name}`;
  }

  if (REFUSED_CRATE_NAMES.includes(name))
  {
    return `Bazel takes no package named ${name}`;
  }

  const programBelow = directCrate.crate.dependencyNames.find((dependencyName) =>
  {
    return crates.some((crate) => crate.name === dependencyName && crate.kind === 'program');
  });

  if (programBelow !== undefined)
  {
    return `it depends on ${programBelow}, which is a program`;
  }

  if (!directCrate.filePaths.includes(directCrate.crate.rootPath))
  {
    return `it holds no root file ${directCrate.crate.rootPath}`;
  }

  const oddPath = directCrate.filePaths.find((path) => !PLAIN_PATH_PATTERN.test(path));

  if (oddPath !== undefined)
  {
    return `the path ${JSON.stringify(oddPath)} holds a character that Bazel may read in another way`;
  }

  return null;
};
