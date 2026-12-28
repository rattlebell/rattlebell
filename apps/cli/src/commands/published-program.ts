import type { ServedProgram } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildWebVersionFolderPath } from '@rattlebell/contract/web-paths';

import type { CommandContext, PersonQuestion } from '../command.ts';
import type { RichText } from '../output/blocks.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { ProgramMachine, ProgramSupply, ReadyProgram } from '../resolve/published-program.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { CompilerCommandText } from '../toolchain/host.ts';
import type { PreparedBuild } from '../toolchain/published-build.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { findNotStoredError, nameEachMissingDocument } from '../lib/offline.ts';
import { buildAside, buildNote, buildStatus } from '../output/blocks.ts';
import { toOneLine } from '../resolve/foreign-text.ts';
import { formatResolvedPackage, resolvePublishedPackage } from '../resolve/published-package.ts';
import { findProgramSupply, hasServedFileOfEach } from '../resolve/published-program.ts';
import { buildMacToolchainNotListedError, findMacBuildToolchain } from '../resolve/toolchain-lock.ts';
import { formatRefusedVersion } from '../resolve/version-refusals.ts';
import { findProgramMachine, pythonToMacRoute } from '../toolchain/host.ts';
import { buildPublishedPrograms, findMissingBuildTexts } from '../toolchain/published-build.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';
import { confirmStep, isYesAnswer } from './unconfirmed-step.ts';

export type LoadedPackage = {
  resolved: ResolvedPackage;
  machine: ProgramMachine;
  // Where a person reads the source of the version.
  sourceUrl: string;
};

// Reads the documents of the registry alone: it asks nothing and downloads no file.
export const loadPublishedPackage = async (params: {
  context: CommandContext;
  // One per run of a command.
  loadDocument: LoadDocument;
  name: PackageName;
  // null takes the newest one an install would take.
  version: Version | null;
  // The sentence that names the way to another version; null where a call without a version takes the newest one.
  otherVersionFix: string | null;
}): Promise<BellResult<LoadedPackage>> =>
{
  params.context.report({
    kind: 'activity',
    label: `Resolving ${formatPackageDisplayName(params.name)}`,
    progress: null,
  });

  const resolved = await nameEachMissingDocument(params.loadDocument, (loadDocument) =>
  {
    return resolvePublishedPackage({
      name: params.name,
      version: params.version,
      otherVersionFix: params.otherVersionFix,
      loadDocument: loadDocument,
      now: params.context.now(),
    });
  });

  if (!resolved.success)
  {
    return resolved;
  }

  const sourcePath = buildWebVersionFolderPath({
    name: params.name,
    version: resolved.value.version.version,
    folderPath: '',
  });

  return {
    success: true,
    value: {
      resolved: resolved.value,
      machine: findProgramMachine(params.context.host, await params.context.host.loadCpuInfoText()),
      sourceUrl: `${params.context.registryUrl}${sourcePath}`,
    },
  };
};

type BuildToPrepare = {
  context: CommandContext;
  loaded: LoadedPackage;
  names: ProgramName[];
  commandText: CompilerCommandText;
};

const formatMissingToolchainFix = (params: BuildToPrepare): string =>
{
  const { resolved, sourceUrl } = params.loaded;
  const wayText = hasServedFileOfEach(resolved, params.names)
    ? `Run \`${params.commandText}\` on x86-64 Linux with AVX2 until the registry lists a toolchain for a Mac.`
    : 'Run the command again once the registry lists a toolchain for a Mac. It serves no file for x86-64 Linux either.';

  return `${wayText} The source is at ${sourceUrl} to read.`;
};

const prepareBuild = async (params: BuildToPrepare): Promise<BellResult<PreparedBuild>> =>
{
  const route = pythonToMacRoute({
    python: await params.context.host.loadPythonProbe(),
    commandText: params.commandText,
    otherWayText: null,
  });

  if (!route.success)
  {
    return route;
  }

  const loadToolchains = buildRunToolchainLoader(params.context);
  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const toolchain = findMacBuildToolchain(toolchains.value, params.loaded.resolved.provedWith);

  return toolchain === null
    ? { success: false, error: buildMacToolchainNotListedError(null, formatMissingToolchainFix(params)) }
    : { success: true, value: { route: route.value, toolchain: toolchain } };
};

const proofTexts: Record<ProgramSupply['kind'], { state: string; meaning: string; }> = {
  proved: {
    state: 'proved',
    meaning:
      'Proved means no undefined behaviour. The program can still crash or do something you do not want, such as delete your files.',
  },
  built: {
    state: 'tested, not proved',
    meaning:
      'This machine builds the program from its source, and no proof covers what it builds. It can crash or do something you do not want, such as delete your files.',
  },
};

// What the proof says of a program, such as "tested, not proved".
export const formatProofState = (origin: ProgramSupply['kind']): string =>
{
  return proofTexts[origin].state;
};

const formatSupply = (supply: ProgramSupply): string =>
{
  const name = supply.kind === 'proved' ? supply.program.name : supply.name;

  return `${name} (${formatProofState(supply.kind)})`;
};

// null for a program built here that the registry serves for no machine. A file it serves for another machine is built
// from the same packages, so its texts hold here too.
const findLicensesPath = (resolved: ResolvedPackage, supply: ProgramSupply): string | null =>
{
  if (supply.kind === 'proved')
  {
    return supply.program.licensesPath;
  }

  const served = (resolved.programSet?.programs ?? [])
    .filter((program) => program.state === 'served')
    .find((program) => program.name === supply.name);

  return served?.licensesPath ?? null;
};

type VersionToConfirm = {
  context: CommandContext;
  loaded: LoadedPackage;
  supplies: ProgramSupply[];
  confirmedCallText: string;
};

type VersionFact = [label: string, text: string];

const listVersionFacts = (params: VersionToConfirm): VersionFact[] =>
{
  const { resolved, sourceUrl } = params.loaded;
  const { registryUrl } = params.context;
  const licensesPaths = new Set(params.supplies.map((supply) => findLicensesPath(resolved, supply)));
  const newestPassedOver = resolved.passedOver[0];

  return [
    ...params.supplies.map((supply): VersionFact => ['Program', formatSupply(supply)]),
    ['Owner', resolved.owner],
    ['License', toOneLine(resolved.version.license)],
    ...[...licensesPaths].flatMap((path): VersionFact[] =>
    {
      return path === null ? [] : [['License texts', `${registryUrl}${path}`]];
    }),
    ['Source', sourceUrl],
    ...(registryUrl === DEFAULT_REGISTRY_URL ? [] : [['Registry', registryUrl] satisfies VersionFact]),
    ...(newestPassedOver === undefined
      ? []
      : [['Not taken', toOneLine(formatRefusedVersion(newestPassedOver))] satisfies VersionFact]),
  ];
};

const buildVersionQuestion = (params: VersionToConfirm): PersonQuestion =>
{
  const supplyKinds = [...new Set(params.supplies.map((supply) => supply.kind))];

  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: `Code of ${formatResolvedPackage(params.loaded.resolved)} will run with the rights of your user`,
        body: [
          {
            kind: 'table',
            header: null,
            rows: listVersionFacts(params).map(([label, text]): RichText[] => [buildAside(label), text]),
          },
          buildNote(...supplyKinds.map((kind) => proofTexts[kind].meaning)),
          buildNote(buildAside('A yes counts for every program of this version, and bell does not ask again.')),
        ],
      }),
    ],
    question: 'Allow it to run? [y/N]',
  };
};

// Ends the command unless a person agrees to the version, or did so before.
const confirmVersion = async (params: VersionToConfirm): Promise<BellResult<null>> =>
{
  const { resolved } = params.loaded;
  const version = {
    registryUrl: params.context.registryUrl,
    name: resolved.name,
    version: resolved.version.version,
  };

  if (await params.context.approvals.hasApproval(version))
  {
    return { success: true, value: null };
  }

  const confirmed = await confirmStep({
    askPerson: params.context.askPerson,
    question: buildVersionQuestion(params),
    isConfirming: isYesAnswer,
    expectedAnswer: 'yes',
    step: `the run of code of ${formatResolvedPackage(resolved)}`,
    confirmation:
      `Run the command again at a terminal and answer the question with y, or put --yes before the name of the package, as in \`${params.confirmedCallText}\`.`,
  });

  if (!confirmed.success)
  {
    return confirmed;
  }

  const saved = await params.context.approvals.saveApproval(version);

  if (!saved.success)
  {
    params.context.report({
      kind: 'notice',
      text: `bell could not keep your answer, so it asks again next time. ${saved.error.message}`,
    });
  }

  return confirmed;
};

const formatProgramText = (resolved: ResolvedPackage, program: ServedProgram): string =>
{
  return `${program.name} of ${formatResolvedPackage(resolved)}`;
};

const downloadProgram = async (params: {
  context: CommandContext;
  resolved: ResolvedPackage;
  program: ServedProgram;
}): Promise<BellResult<string>> =>
{
  const programText = formatProgramText(params.resolved, params.program);

  params.context.report({
    kind: 'activity',
    label: `Downloading ${programText}, ${formatByteSize(params.program.sizeBytes)}`,
    progress: null,
  });

  const content = toServedFileStream({
    answer: await params.context.registry.fetchProgram({
      program: params.program,
      text: `program ${programText}`,
    }),
    fileText: `the program ${programText}`,
  });

  return content.success
    ? params.context.programs.addProgram({
      program: params.program,
      sizeBytes: params.program.sizeBytes,
      content: content.value,
    })
    : content;
};

const loadProvedProgram = async (params: {
  context: CommandContext;
  resolved: ResolvedPackage;
  program: ServedProgram;
}): Promise<BellResult<ReadyProgram>> =>
{
  const stored = await params.context.programs.loadProgram(params.program);

  if (!stored.success)
  {
    return stored;
  }

  const path: BellResult<string> = stored.value === null
    ? await downloadProgram(params)
    : { success: true, value: stored.value };

  if (!path.success)
  {
    return path;
  }

  return {
    success: true,
    value: {
      name: params.program.name,
      path: path.value,
      integrity: params.program.integrity,
      target: params.program.target,
      origin: 'proved',
    },
  };
};

// null in a run that may download, and in one offline that holds every program and every piece of the build.
const findOfflineFault = async (params: {
  context: CommandContext;
  resolved: ResolvedPackage;
  servedPrograms: ServedProgram[];
  // null where nothing is built from the source.
  prepared: BellResult<PreparedBuild> | null;
}): Promise<BellError | null> =>
{
  if (params.context.offline === null)
  {
    return null;
  }

  // What no download mends comes first. The one thing prepareBuild takes from the store is the list of the toolchains,
  // which the error below names beside everything else.
  if (params.prepared?.success === false && params.prepared.error.code !== 'not-stored')
  {
    return params.prepared.error;
  }

  const programTexts = await collectEachResult(params.servedPrograms, async (program): Promise<BellResult<string[]>> =>
  {
    const stored = await params.context.programs.loadProgram(program);

    if (!stored.success)
    {
      return stored;
    }

    return {
      success: true,
      value: stored.value === null ? [`the program ${formatProgramText(params.resolved, program)}`] : [],
    };
  });

  if (!programTexts.success)
  {
    return programTexts.error;
  }

  const buildTexts = params.prepared === null ? [] : await findMissingBuildTexts({
    context: params.context,
    resolved: params.resolved,
    toolchain: params.prepared.success ? params.prepared.value.toolchain : null,
  });

  return findNotStoredError([...programTexts.value.flat(), ...buildTexts]);
};

// Brings the programs into the store of this machine, in no order. What can refuse them without a download of a file
// does so before the question, and no byte of a program or of its source comes before the answer.
export const bringPublishedPrograms = async (params: {
  context: CommandContext;
  loaded: LoadedPackage;
  // Of the names of the loaded package.
  names: ProgramName[];
  // As a person typed it; null takes the one of the machine.
  wantedTarget: string | null;
  // Whether the caller holds an answer to the question already.
  isConfirmed: boolean;
  commandText: CompilerCommandText;
  // The whole call that passes without the question, such as `bell x --yes --bin migrate @acme/http@1.0.0`.
  confirmedCallText: string;
}): Promise<BellResult<ReadyProgram[]>> =>
{
  const { resolved, machine, sourceUrl } = params.loaded;
  const supplies = collectResults(params.names.map((name) =>
  {
    return findProgramSupply({
      resolved: resolved,
      name: name,
      wantedTarget: params.wantedTarget,
      machine: machine,
      sourceUrl: sourceUrl,
      commandText: params.commandText,
    });
  }));

  if (!supplies.success)
  {
    return supplies;
  }

  const builtNames = supplies.value.flatMap((supply) => supply.kind === 'built' ? [supply.name] : []);
  const prepared = builtNames.length === 0
    ? null
    : await prepareBuild({
      context: params.context,
      loaded: params.loaded,
      names: builtNames,
      commandText: params.commandText,
    });

  const servedPrograms = supplies.value.flatMap((supply) => supply.kind === 'proved' ? [supply.program] : []);
  const offlineFault = await findOfflineFault({
    context: params.context,
    resolved: resolved,
    servedPrograms: servedPrograms,
    prepared: prepared,
  });

  if (offlineFault !== null)
  {
    return { success: false, error: offlineFault };
  }

  if (prepared !== null && !prepared.success)
  {
    return prepared;
  }

  const confirmed: BellResult<null> = params.isConfirmed
    ? { success: true, value: null }
    : await confirmVersion({
      context: params.context,
      loaded: params.loaded,
      supplies: supplies.value,
      confirmedCallText: params.confirmedCallText,
    });

  if (!confirmed.success)
  {
    return confirmed;
  }

  const provedPrograms = await collectEachResult(servedPrograms, (program) =>
  {
    return loadProvedProgram({ context: params.context, resolved: resolved, program: program });
  });

  if (!provedPrograms.success || prepared === null)
  {
    return provedPrograms;
  }

  // Each call builds anew: the store finds a program by the SHA-256 the registry lists, and it lists none for a build.
  const builtPrograms = await buildPublishedPrograms({
    context: params.context,
    resolved: resolved,
    names: builtNames,
    prepared: prepared.value,
    commandText: params.commandText,
  });

  return builtPrograms.success
    ? { success: true, value: [...provedPrograms.value, ...builtPrograms.value] }
    : builtPrograms;
};
