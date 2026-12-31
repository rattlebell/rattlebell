import type { ServedProgram } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { CandidateContext, YoungVersion } from '@rattlebell/resolver/version-refusals';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildWebVersionFolderPath } from '@rattlebell/contract/web-paths';
import { formatShortList } from '@rattlebell/resolver/format-limited-list';
import { formatRelativeTime } from '@rattlebell/resolver/format-relative-time';
import { formatRefusedVersion, getVersionAgeMs, projectlessRoot } from '@rattlebell/resolver/version-refusals';

import type { CommandContext, PersonQuestion } from '../command.ts';
import type { ApprovalState, ApprovedFiles, NeededFiles, VersionToApprove } from '../lib/program-approvals.ts';
import type { Fact } from '../output/blocks.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { FindOtherWay, ProgramMachine, ProgramSupply, ReadyProgram } from '../resolve/published-program.ts';
import type { LoadDocument, ReleaseAgeFixes } from '../resolve/resolve.ts';
import type { CompilerCommandText, ProgramRouteKind } from '../toolchain/host.ts';
import type { PreparedBuild } from '../toolchain/published-build.ts';

import { refuseArguments } from '../command.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
import { findNotStoredError } from '../lib/offline.ts';
import { buildAside, buildFactTable, buildNote, buildStatus } from '../output/blocks.ts';
import { formatWaitingFix, formatYoungFix } from '../output/install-report.ts';
import { formatResolvedPackage } from '../resolve/published-package.ts';
import { findProgramSupply, getSupplyTarget } from '../resolve/published-program.ts';
import { buildMacToolchainNotListedError, findVersionToolchain, toMacCompiler } from '../resolve/toolchain-lock.ts';
import { COMPILER_IMAGE_TEXT } from '../toolchain/docker/faults.ts';
import { findProgramMachine, pythonToMacRoute } from '../toolchain/host.ts';
import { loadLocalCompiler } from '../toolchain/local-compiler.ts';
import { prepareProgramRoute } from '../toolchain/program-run.ts';
import { buildPublishedPrograms } from '../toolchain/published-build.ts';
import { findMissingBuildTexts, listSourceVersions, resolveReportedPackage } from '../toolchain/published-project.ts';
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

// Every version younger than the default minimum release age, a young fix too, by name.
export const listTakenYoungVersions = (resolved: ResolvedPackage): TakenYoungVersion[] =>
{
  return [...resolved.youngFixes, ...resolved.youngVersions]
    .map((young) =>
    {
      return { name: young.name, version: young.version, publishedAt: young.publishedAt };
    })
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
};

// Of a result for which nothing was resolved.
export const emptyReleaseAgeFixes: ReleaseAgeFixes = { youngFixes: [], waitingFixes: [] };

// The pair alone, as a result lists it for --json.
export const getReleaseAgeFixes = (fixes: ReleaseAgeFixes): ReleaseAgeFixes =>
{
  return { youngFixes: fixes.youngFixes, waitingFixes: fixes.waitingFixes };
};

// One notice with a line for each fix, since a line can end with what a publisher wrote; none without a fix.
export const reportReleaseAgeFixes = (context: CommandContext, resolved: ResolvedPackage): void =>
{
  const lines = [
    ...resolved.youngFixes.map((fix) => `Skips the minimum release age: ${formatYoungFix(fix)}`),
    ...resolved.waitingFixes.map((fix) => `Waits for the minimum release age: ${formatWaitingFix(fix)}`),
  ];

  if (lines.length > 0)
  {
    context.report({ kind: 'notice', text: lines.join('\n') });
  }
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
  const resolved = await resolveReportedPackage({
    report: params.context.report,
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
  compilerFolderPath: string | null;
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

  if (params.compilerFolderPath !== null)
  {
    const local = await loadLocalCompiler(params.compilerFolderPath);

    return local.success ? { success: true, value: { route: route.value, toolchain: local.value } } : local;
  }

  const loadToolchains = buildRunToolchainLoader(params.context);
  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const toolchain = findVersionToolchain(toolchains.value, toMacCompiler(params.loaded.resolved.provedWith));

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
  // Whether programs of this version stand on this machine already, so that the question comes for other files.
  isVersionKept: boolean;
  confirmedCallText: string;
};

const listAgeFacts = (resolved: ResolvedPackage, now: Date): Fact[] =>
{
  const isYoung = listTakenYoungVersions(resolved).some((young) => young.name === resolved.name);
  const youngBelow = resolved.youngVersions.filter((young) => young.name !== resolved.name);
  const ageText = formatRelativeTime(-getVersionAgeMs(resolved.version.publishedAt, now));
  const youngTexts = youngBelow.map((young) =>
  {
    return `${formatPackageVersionDisplayName(young.name, young.version)} (published ${
      formatRelativeTime(-getVersionAgeMs(young.publishedAt, now))
    })`;
  });

  return [
    [
      'Published',
      isYoung
        ? `${ageText}, less than the ${projectlessRoot.minimumReleaseAgeHours} hours bell waits for by default`
        : ageText,
    ],
    ...(youngTexts.length === 0 ? [] : [['Young below', formatShortList(youngTexts)] satisfies Fact]),
    ...resolved.youngFixes.map((fix): Fact => ['Young fix', formatYoungFix(fix)]),
    ...resolved.waitingFixes.map((fix): Fact => ['Waiting fix', formatWaitingFix(fix)]),
  ];
};

const listVersionFacts = (params: VersionToConfirm): Fact[] =>
{
  const { resolved, sourceUrl } = params.loaded;
  const { registryUrl } = params.context;
  // The address of the texts of a private program opens only with a signature, which the document no longer holds.
  const licensesPaths = params.context.registryReading.canBePrivate(resolved.name)
    ? []
    : new Set(params.supplies.map((supply) => findLicensesPath(resolved, supply)));
  const newestPassedOver = resolved.passedOver[0];

  return [
    ...params.supplies.map((supply): Fact => ['Program', formatSupply(supply)]),
    ...listAgeFacts(resolved, params.context.now()),
    ['Owner', resolved.owner],
    ['License', toOneLine(resolved.version.license)],
    ...[...licensesPaths].flatMap((path): Fact[] =>
    {
      return path === null ? [] : [['License texts', `${registryUrl}${path}`]];
    }),
    ['Source', sourceUrl],
    ...(registryUrl === DEFAULT_REGISTRY_URL ? [] : [['Registry', registryUrl] satisfies Fact]),
    ...(newestPassedOver === undefined
      ? []
      : [['Not taken', toOneLine(formatRefusedVersion(newestPassedOver))] satisfies Fact]),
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
    approval:
      'A yes counts for every program of this version as the registry lists them now. bell asks again only when their files change.',
  },
  container: {
    title: 'in Docker',
    reach:
      'In Docker the program reaches the current folder, which it can change, the variables of your shell without those of bell, and the network with the services of this machine. It reaches nothing else of this machine.',
    approval:
      'A yes counts for every program of this version in Docker as the registry lists them now. bell asks again there only when their files change. It asks before one runs with the rights of your user.',
  },
};

// Why the question comes for a version a person agreed to before; null for a version nobody agreed to.
const repeatTexts: Record<Exclude<ApprovalState, 'approved'>, string | null> = {
  changed:
    'The program files of this version changed since you agreed to run it: the registry lists other files for it now, as it does once the version is proved with a new version of a package below it.',
  unrecorded:
    'You agreed to this version with an older bell, which did not keep which program files a yes covers. So bell asks once more.',
  none: null,
};

const buildVersionQuestion = (
  params: VersionToConfirm,
  approvalState: Exclude<ApprovalState, 'approved'>,
): PersonQuestion =>
{
  const repeatText = repeatTexts[approvalState];

  const supplyKinds = [...new Set(params.supplies.map((supply) => supply.kind))];
  const texts = routeTexts[params.routeKind];

  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: `Code of ${formatResolvedPackage(params.loaded.resolved)} will run ${texts.title}`,
        body: [
          ...(repeatText === null ? [] : [buildNote(repeatText)]),
          buildFactTable(listVersionFacts(params)),
          buildNote(...supplyKinds.map((kind) => proofTexts[kind].meaning)),
          ...(texts.reach === null ? [] : [buildNote(texts.reach)]),
          buildNote(buildAside(texts.approval)),
        ],
      }),
    ],
    question: 'Allow it to run? [y/N]',
  };
};

const sortIntegrities = (integrities: Integrity[]): Integrity[] =>
{
  return [...new Set(integrities)].toSorted(compareCodeUnits);
};

// What a yes to the version covers: every file the registry serves of its programs now, those of the call among them,
// and the sources a build takes.
const listFilesToApprove = (params: VersionToConfirm, needed: NeededFiles): ApprovedFiles =>
{
  const { resolved } = params.loaded;
  const servedPrograms = (resolved.programSet?.programs ?? []).filter((program) => program.state === 'served');

  return {
    programs: sortIntegrities([...servedPrograms.map((program) => program.integrity), ...needed.programs]),
    sources: sortIntegrities(listSourceVersions(resolved).map((version) => version.integrity)),
  };
};

const listNeededFiles = (params: Pick<VersionToConfirm, 'loaded' | 'supplies'>): NeededFiles =>
{
  const sourceVersions = listSourceVersions(params.loaded.resolved);

  return {
    programs: params.supplies.flatMap((supply) => supply.kind === 'proved' ? [supply.program.integrity] : []),
    sources: params.supplies.some((supply) => supply.kind === 'built')
      ? sortIntegrities(sourceVersions.map((version) => version.integrity))
      : null,
  };
};

const getVersionToApprove = (context: CommandContext, loaded: LoadedPackage): VersionToApprove =>
{
  return {
    registryUrl: context.registryUrl,
    name: loaded.resolved.name,
    version: loaded.resolved.version.version,
  };
};

// A preview checks the same files on the same route as the command it describes.
export const isVersionApproved = async (
  context: CommandContext,
  loaded: LoadedPackage,
  prepared: PreparedPrograms | null,
): Promise<boolean> =>
{
  if (prepared === null)
  {
    return true;
  }

  const needed = listNeededFiles({ loaded: loaded, supplies: prepared.supplies });

  return await context.approvals.findApproval(getVersionToApprove(context, loaded), needed, prepared.routeKind)
    === 'approved';
};

// Ends the command unless a person agrees to the files of the version, or did so before.
const confirmVersion = async (params: VersionToConfirm): Promise<BellResult<null>> =>
{
  const { resolved } = params.loaded;
  const version = getVersionToApprove(params.context, params.loaded);
  const needed = listNeededFiles(params);
  const approvalState = await params.context.approvals.findApproval(version, needed, params.routeKind);

  if (approvalState === 'approved')
  {
    return { success: true, value: null };
  }

  const confirmed = await confirmStep({
    askPerson: params.context.askPerson,
    // The programs that are kept had an answer, which no file of the approvals may hold.
    question: buildVersionQuestion(
      params,
      approvalState === 'none' && params.isVersionKept ? 'changed' : approvalState,
    ),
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

  const saved = await params.context.approvals.saveApproval(
    version,
    listFilesToApprove(params, needed),
    params.routeKind,
  );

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
      name: params.resolved.name,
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
      canBePrivate: params.context.registryReading.canBePrivate(params.resolved.name),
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

// null in a run that may download, and in one offline that holds every program, every piece of the build, and the image
// the programs run in.
const findOfflineFault = async (params: {
  context: CommandContext;
  resolved: ResolvedPackage;
  isImageAbsent: boolean;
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

  return findNotStoredError([
    ...(params.isImageAbsent ? [COMPILER_IMAGE_TEXT] : []),
    ...programTexts.value.flat(),
    ...buildTexts,
  ]);
};

type ProgramsToPrepare = {
  context: CommandContext;
  loaded: LoadedPackage;
  names: ProgramName[];
  wantedTarget: string | null;
  // A compiler folder chosen for this call alone, for the programs built here.
  compilerFolderPath?: string | null;
  commandText: CompilerCommandText;
  findOtherWay: FindOtherWay;
};

type ProgramConfirmation = {
  isConfirmed: boolean;
  isVersionKept: boolean;
  confirmedCallText: string;
};

export type PreparedPrograms = {
  supplies: ProgramSupply[];
  build: PreparedBuild | null;
  routeKind: ProgramRouteKind;
};

// Refuse what the machine, the registry or the offline store cannot supply before asking about any program.
export const preparePublishedPrograms = async (
  params: ProgramsToPrepare,
): Promise<BellResult<PreparedPrograms | null>> =>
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
    return { success: true, value: null };
  }

  const compilerFolderPath = params.compilerFolderPath ?? null;

  if (params.commandText === 'bell x' && compilerFolderPath !== null && firstSupply.kind !== 'built')
  {
    return refuseArguments('x', 'Leave out --compiler to run the file the registry serves for this target.');
  }

  // The machine and the wanted target alone decide the target, so every program of the call has this one.
  const preparedRoute = await prepareProgramRoute({
    context: params.context,
    commandText: params.commandText,
    target: getSupplyTarget(firstSupply),
    folderPath: params.context.cwd,
  });

  if (!preparedRoute.success)
  {
    return preparedRoute;
  }

  const { route, isImageAbsent } = preparedRoute.value;

  const builtNames = supplies.value.flatMap((supply) => supply.kind === 'built' ? [supply.name] : []);
  const prepared = builtNames.length === 0
    ? null
    : await prepareBuild({
      context: params.context,
      loaded: params.loaded,
      names: builtNames,
      compilerFolderPath: compilerFolderPath,
      commandText: params.commandText,
      findOtherWay: params.findOtherWay,
    });

  const servedPrograms = supplies.value.flatMap((supply) => supply.kind === 'proved' ? [supply.program] : []);
  const offlineFault = await findOfflineFault({
    context: params.context,
    resolved: resolved,
    isImageAbsent: isImageAbsent,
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

  return {
    success: true,
    value: { supplies: supplies.value, build: prepared?.value ?? null, routeKind: route.kind },
  };
};

// No byte of a program or of its source comes before the answer. The notice of the fixes stands also where there is
// nothing to bring, such as for a kept version whose fix still waits.
export const bringPreparedPrograms = async (
  params: Omit<ProgramsToPrepare, 'names' | 'wantedTarget'> & ProgramConfirmation & {
    // null where the machine holds every program already.
    prepared: PreparedPrograms | null;
  },
): Promise<BellResult<ReadyProgram[]>> =>
{
  reportReleaseAgeFixes(params.context, params.loaded.resolved);

  if (params.prepared === null)
  {
    return { success: true, value: [] };
  }

  const { resolved } = params.loaded;
  const { supplies, routeKind, build } = params.prepared;
  const servedPrograms = supplies.flatMap((supply) => supply.kind === 'proved' ? [supply.program] : []);
  const builtNames = supplies.flatMap((supply) => supply.kind === 'built' ? [supply.name] : []);
  const confirmed: BellResult<null> = params.isConfirmed
    ? { success: true, value: null }
    : await confirmVersion({
      context: params.context,
      loaded: params.loaded,
      supplies: supplies,
      routeKind: routeKind,
      isVersionKept: params.isVersionKept,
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

  if (!provedPrograms.success)
  {
    return provedPrograms;
  }

  // Each call builds anew: the store finds a program by the SHA-256 the registry lists, and it lists none for a build.
  const builtPrograms: BellResult<ReadyProgram[]> = build === null
    ? { success: true, value: [] }
    : await buildPublishedPrograms({
      context: params.context,
      resolved: resolved,
      names: builtNames,
      prepared: build,
      commandText: params.commandText,
      findOtherWay: params.findOtherWay,
    });

  if (!builtPrograms.success)
  {
    return builtPrograms;
  }

  return { success: true, value: [...provedPrograms.value, ...builtPrograms.value] };
};

export const bringPublishedPrograms = async (
  params: ProgramsToPrepare & ProgramConfirmation,
): Promise<BellResult<ReadyProgram[]>> =>
{
  const prepared = await preparePublishedPrograms(params);

  return prepared.success ? bringPreparedPrograms({ ...params, prepared: prepared.value }) : prepared;
};
