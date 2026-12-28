import type { ServedProgram } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, YoungVersion } from '@rattlebell/resolver/version-refusals';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildWebVersionFolderPath } from '@rattlebell/contract/web-paths';
import { formatRelativeTime } from '@rattlebell/resolver/format-relative-time';
import { formatRefusedVersion, formatVersionList, projectlessRoot } from '@rattlebell/resolver/version-refusals';

import type { CommandContext, PersonQuestion } from '../command.ts';
import type { RichText } from '../output/blocks.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { FindOtherWay, ProgramMachine, ProgramSupply, ReadyProgram } from '../resolve/published-program.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { CompilerCommandText, ProgramRouteKind } from '../toolchain/host.ts';
import type { PreparedBuild } from '../toolchain/published-build.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { buildAside, buildNote, buildStatus } from '../output/blocks.ts';
import { formatResolvedPackage, resolvePublishedPackage } from '../resolve/published-package.ts';
import { findProgramSupply, getSupplyTarget } from '../resolve/published-program.ts';
import { buildMacToolchainNotListedError, findMacBuildToolchain } from '../resolve/toolchain-lock.ts';
import { findProgramMachine, pythonToMacRoute } from '../toolchain/host.ts';
import { prepareProgramRoute } from '../toolchain/program-run.ts';
import { buildPublishedPrograms } from '../toolchain/published-build.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';
import { confirmStep, isYesAnswer } from './unconfirmed-step.ts';

export type LoadedPackage = {
  resolved: ResolvedPackage;
  // Which programs the command takes on this machine.
  machine: ProgramMachine;
  // Where a person reads the source of the version.
  sourceUrl: string;
};

// What `bell x` runs on this machine, itself or in Docker.
export const loadRunMachine = async (context: CommandContext): Promise<ProgramMachine> =>
{
  return findProgramMachine(context.host, await context.host.loadCpuInfoText());
};

// A young version of a result, as --json lists it.
export type TakenYoungVersion = Pick<YoungVersion, 'name' | 'version' | 'publishedAt'>;

export const listTakenYoungVersions = (resolved: ResolvedPackage): TakenYoungVersion[] =>
{
  return resolved.youngVersions.map((young) =>
  {
    return { name: young.name, version: young.version, publishedAt: young.publishedAt };
  });
};

// Reads the documents of the registry alone: it asks nothing and downloads no file.
export const loadPublishedPackage = async (params: {
  context: CommandContext;
  machine: ProgramMachine;
  // Which versions the command takes, with what it does about a young one.
  candidateContext: CandidateContext;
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

  const resolved = await resolvePublishedPackage({
    name: params.name,
    version: params.version,
    otherVersionFix: params.otherVersionFix,
    loadDocument: params.loadDocument,
    context: params.candidateContext,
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
      machine: params.machine,
      sourceUrl: `${params.context.registryUrl}${sourcePath}`,
    },
  };
};

type BuildToPrepare = {
  context: CommandContext;
  loaded: LoadedPackage;
  names: ProgramName[];
  commandText: CompilerCommandText;
  findOtherWay: FindOtherWay;
};

const formatMissingToolchainFix = (params: BuildToPrepare, otherWayText: string | null): string =>
{
  const wayText = otherWayText
    ?? 'Run the command again once the registry lists a toolchain for a Mac. It serves no file for x86-64 Linux either.';

  return `${wayText} The source is at ${params.loaded.sourceUrl} to read.`;
};

const prepareBuild = async (params: BuildToPrepare): Promise<BellResult<PreparedBuild>> =>
{
  const otherWayText = params.findOtherWay(params.names, 'aarch64-darwin')?.text ?? null;
  const route = pythonToMacRoute({
    python: await params.context.host.loadPythonProbe(),
    commandText: params.commandText,
    otherWayText: otherWayText,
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
    ? { success: false, error: buildMacToolchainNotListedError(null, formatMissingToolchainFix(params, otherWayText)) }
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
  // How the programs will run.
  routeKind: ProgramRouteKind;
  confirmedCallText: string;
};

// Such as "3 hours ago". The clock of the registry may run ahead, and no version comes out at a time to come.
const formatVersionAge = (publishedAt: string, now: Date): string =>
{
  return formatRelativeTime(Math.min(-1, Date.parse(publishedAt) - now.getTime()));
};

type VersionFact = [label: string, text: string];

const listAgeFacts = (resolved: ResolvedPackage, now: Date): VersionFact[] =>
{
  const isYoung = resolved.youngVersions.some((young) => young.name === resolved.name);
  const youngBelow = resolved.youngVersions.filter((young) => young.name !== resolved.name);
  const ageText = formatVersionAge(resolved.version.publishedAt, now);
  const youngTexts = youngBelow.map((young) =>
  {
    return `${formatPackageVersionDisplayName(young.name, young.version)} (published ${
      formatVersionAge(young.publishedAt, now)
    })`;
  });

  return [
    [
      'Published',
      isYoung
        ? `${ageText}, less than the ${projectlessRoot.minimumReleaseAgeHours} hours bell waits for by default`
        : ageText,
    ],
    ...(youngTexts.length === 0 ? [] : [['Young below', formatVersionList(youngTexts)] satisfies VersionFact]),
  ];
};

const listVersionFacts = (params: VersionToConfirm): VersionFact[] =>
{
  const { resolved, sourceUrl } = params.loaded;
  const { registryUrl } = params.context;
  const licensesPaths = new Set(params.supplies.map((supply) => findLicensesPath(resolved, supply)));
  const newestPassedOver = resolved.passedOver[0];

  return [
    ...params.supplies.map((supply): VersionFact => ['Program', formatSupply(supply)]),
    ...listAgeFacts(resolved, params.context.now()),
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

type RouteTexts = {
  // Behind "Code of @acme/http 1.2.0 will run".
  title: string;
  // What the program reaches; null where that is all the user does.
  reach: string | null;
  approval: string;
};

const routeTexts: Record<ProgramRouteKind, RouteTexts> = {
  native: {
    title: 'with the rights of your user',
    reach: null,
    approval: 'A yes counts for every program of this version, and bell does not ask again.',
  },
  container: {
    title: 'in Docker',
    reach:
      'In Docker the program reaches the current folder, which it can change, the variables of your shell without those of bell, and the network with the services of this machine. It reaches nothing else of this machine.',
    approval:
      'A yes counts for every program of this version in Docker, and bell does not ask again there. It asks before one runs with the rights of your user.',
  },
};

const buildVersionQuestion = (params: VersionToConfirm): PersonQuestion =>
{
  const supplyKinds = [...new Set(params.supplies.map((supply) => supply.kind))];
  const texts = routeTexts[params.routeKind];

  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: `Code of ${formatResolvedPackage(params.loaded.resolved)} will run ${texts.title}`,
        body: [
          {
            kind: 'table',
            header: null,
            rows: listVersionFacts(params).map(([label, text]): RichText[] => [buildAside(label), text]),
          },
          buildNote(...supplyKinds.map((kind) => proofTexts[kind].meaning)),
          ...(texts.reach === null ? [] : [buildNote(texts.reach)]),
          buildNote(buildAside(texts.approval)),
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

  if (await params.context.approvals.hasApproval(version, params.routeKind))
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

  const saved = await params.context.approvals.saveApproval(version, params.routeKind);

  if (!saved.success)
  {
    params.context.report({
      kind: 'notice',
      text: `bell could not keep your answer, so it asks again next time. ${saved.error.message}`,
    });
  }

  return confirmed;
};

const downloadProgram = async (params: {
  context: CommandContext;
  resolved: ResolvedPackage;
  program: ServedProgram;
}): Promise<BellResult<string>> =>
{
  const programText = `${params.program.name} of ${formatResolvedPackage(params.resolved)}`;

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

// Brings the programs into the store of this machine, in no order. What can refuse them without a download of a file,
// Docker included, does so before the question, and no byte of a program or of its source comes before the answer.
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
  // The whole call that passes without the question, such as `bell x --bin migrate --yes @acme/http@1.0.0`.
  confirmedCallText: string;
  findOtherWay: FindOtherWay;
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
      findOtherWay: params.findOtherWay,
    });
  }));

  if (!supplies.success)
  {
    return supplies;
  }

  const [firstSupply] = supplies.value;

  if (firstSupply === undefined)
  {
    return { success: true, value: [] };
  }

  // The machine and the wanted target alone decide the target, so every program of the call has this one.
  const route = await prepareProgramRoute({
    context: params.context,
    commandText: params.commandText,
    target: getSupplyTarget(firstSupply),
    folderPath: params.context.cwd,
  });

  if (!route.success)
  {
    return route;
  }

  const builtNames = supplies.value.flatMap((supply) => supply.kind === 'built' ? [supply.name] : []);
  const prepared = builtNames.length === 0
    ? null
    : await prepareBuild({
      context: params.context,
      loaded: params.loaded,
      names: builtNames,
      commandText: params.commandText,
      findOtherWay: params.findOtherWay,
    });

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
      routeKind: route.value.kind,
      confirmedCallText: params.confirmedCallText,
    });

  if (!confirmed.success)
  {
    return confirmed;
  }

  const servedPrograms = supplies.value.flatMap((supply) => supply.kind === 'proved' ? [supply.program] : []);
  const provedPrograms = await collectEachResult(servedPrograms, (program) =>
  {
    return loadProvedProgram({ context: params.context, resolved: resolved, program: program });
  });

  if (!provedPrograms.success)
  {
    return provedPrograms;
  }

  // Each call builds anew: the store finds a program by the SHA-256 the registry lists, and it lists none for a build.
  const builtPrograms: BellResult<ReadyProgram[]> = prepared === null
    ? { success: true, value: [] }
    : await buildPublishedPrograms({
      context: params.context,
      resolved: resolved,
      names: builtNames,
      prepared: prepared.value,
      commandText: params.commandText,
      findOtherWay: params.findOtherWay,
    });

  if (!builtPrograms.success)
  {
    return builtPrograms;
  }

  return { success: true, value: [...provedPrograms.value, ...builtPrograms.value] };
};
