import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult, Result } from '@rattlebell/contract/errors';
import type { ListedCompilerArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { RunGh } from './gh.ts';
import type { ProofKitRelease, ProofKitReleasePlan, ProofKitReleasePlanFailure } from './release-plan.ts';
import type { RunReport } from './run-report.ts';

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import { compilerArchiveRules } from '@rattlebell/archive/compiler-archive-rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import { buildCompilerProofKitReleaseAssetName } from '@rattlebell/contract/registry-layout';
import { PUBLIC_REPOSITORY } from '@rattlebell/contract/site';

import { loadRepositoryReleases } from './gh.ts';
import { hasEveryArchive, listTooLargeArchives, planProofKitReleases } from './release-plan.ts';
import { buildReleaseBody, buildReleaseTitle } from './release-text.ts';
import { formatRunReport } from './run-report.ts';

const repository = `${PUBLIC_REPOSITORY.owner}/${PUBLIC_REPOSITORY.name}`;

export type KitPublisherEffects = {
  registry: Pick<RegistryClient, 'toolchains' | 'fetchCompilerArchive'>;
  runGh: RunGh;
  writeLine: (line: string) => void;
};

// Faulty once anything was reported as an error, which ends the run red.
export type KitPublisherRunEnd = 'complete' | 'faulty';

type RunStep = () => Promise<RunReport>;

const planFailureReports: Record<ProofKitReleasePlanFailure, RunReport> = {
  'before-first-import': {
    level: 'warning',
    message: 'The registry lists no imported toolchain yet, so this run changes no release.',
  },
  'untrusted-list': {
    level: 'error',
    message:
      `The registry lists no imported toolchain, but ${repository} holds a release of a proof kit, so the list is at fault and this run changes no release.`,
  },
};

const loadListedToolchains = async (effects: KitPublisherEffects): Promise<Result<ListedToolchain[], string>> =>
{
  const list = await effects.registry.toolchains.getToolchainList({});

  if (list.success)
  {
    return { success: true, value: list.value.toolchains };
  }

  // A registry that does not serve the list yet has imported no toolchain, which the plan judges.
  if (list.error.code === 'not-found')
  {
    return { success: true, value: [] };
  }

  return { success: false, error: `The list of toolchains did not load: ${list.error.message}` };
};

// Every delete of the run stands on this plan, so it exists only once the list of the registry answered and parsed.
const loadReleasePlan = async (effects: KitPublisherEffects): Promise<Result<ProofKitReleasePlan, RunReport>> =>
{
  const toolchains = await loadListedToolchains(effects);

  if (!toolchains.success)
  {
    return { success: false, error: { level: 'error', message: toolchains.error } };
  }

  const releases = await loadRepositoryReleases(effects.runGh, repository);

  if (!releases.success)
  {
    const message = `The releases of ${repository} did not load: ${releases.error}`;

    return { success: false, error: { level: 'error', message: message } };
  }

  const plan = planProofKitReleases({ toolchains: toolchains.value, releases: releases.value });

  if (!plan.success)
  {
    return { success: false, error: planFailureReports[plan.error] };
  }

  return plan;
};

const runGhStep = async (params: { runGh: RunGh; args: string[]; successMessage: string; }): Promise<RunReport> =>
{
  const result = await params.runGh(params.args);

  if (!result.success)
  {
    return { level: 'error', message: result.error };
  }

  return { level: 'info', message: params.successMessage };
};

const discardDraft = (runGh: RunGh, tag: string): Promise<RunReport> =>
{
  return runGhStep({
    runGh: runGh,
    // No --cleanup-tag, since the tag of a draft does not exist yet.
    args: ['release', 'delete', tag, '--repo', repository, '--yes'],
    successMessage: `Discarded the draft ${tag}, which an earlier run left.`,
  });
};

const withdrawRelease = (runGh: RunGh, tag: string): Promise<RunReport> =>
{
  return runGhStep({
    runGh: runGh,
    args: ['release', 'delete', tag, '--repo', repository, '--yes', '--cleanup-tag'],
    successMessage: `Withdrew the release ${tag}, whose kit the registry no longer lists.`,
  });
};

// Every call of gh names a release by its tag alone, so the draft must also be the only release of the tag.
const hasVerifiedDraft = async (runGh: RunGh, release: ProofKitRelease): Promise<Result<boolean, string>> =>
{
  const releases = await loadRepositoryReleases(runGh, repository);

  if (!releases.success)
  {
    return releases;
  }

  const [draft, ...otherReleases] = releases.value.filter((candidate) => candidate.tag === release.tag);
  const verified = draft !== undefined
    && otherReleases.length === 0
    && draft.isDraft
    && hasEveryArchive(draft, release);

  return { success: true, value: verified };
};

const publishVerifiedArchives = async (params: {
  runGh: RunGh;
  release: ProofKitRelease;
  archiveFilePaths: string[];
  bodyFilePath: string;
}): Promise<RunReport> =>
{
  await writeFile(params.bodyFilePath, buildReleaseBody(params.release));

  const creation = await params.runGh([
    'release',
    'create',
    params.release.tag,
    ...params.archiveFilePaths,
    '--repo',
    repository,
    '--draft',
    '--latest=false',
    '--title',
    buildReleaseTitle(params.release),
    '--notes-file',
    params.bodyFilePath,
  ]);

  if (!creation.success)
  {
    return { level: 'error', message: creation.error };
  }

  const verification = await hasVerifiedDraft(params.runGh, params.release);

  if (!verification.success)
  {
    return { level: 'error', message: verification.error };
  }

  if (!verification.value)
  {
    return {
      level: 'error',
      message:
        `GitHub holds no single draft ${params.release.tag} with the name, the size, and the SHA-256 of each of its archives, so it stays unpublished; the next run makes it anew.`,
    };
  }

  return runGhStep({
    runGh: params.runGh,
    args: ['release', 'edit', params.release.tag, '--repo', repository, '--draft=false', '--latest=false'],
    successMessage: `Published ${params.release.tag}.`,
  });
};

// Answers the path of the verified file.
const downloadArchive = async (params: {
  effects: KitPublisherEffects;
  archive: ListedCompilerArchive;
  workFolderPath: string;
}): Promise<BellResult<string>> =>
{
  const assetName = buildCompilerProofKitReleaseAssetName(params.archive);
  const answer = await params.effects.registry.fetchCompilerArchive(params.archive);

  if (!answer.success)
  {
    return answer;
  }

  const stream = toArchiveStream({ response: answer.value, archiveText: `the archive ${assetName}` });

  if (!stream.success)
  {
    return stream;
  }

  const archiveFilePath = join(params.workFolderPath, assetName);
  const spooled = await spoolVerifiedArchive({
    stream: stream.value,
    archiveFilePath: archiveFilePath,
    expectedIntegrity: params.archive.integrity,
    expectedSizeBytes: params.archive.sizeBytes,
    rules: compilerArchiveRules[params.archive.kind],
  });

  if (!spooled.success)
  {
    return spooled;
  }

  return { success: true, value: archiveFilePath };
};

// Answers the paths of the verified files in the order of the archives, or the report of why the release is not
// published.
const downloadArchives = async (params: {
  effects: KitPublisherEffects;
  release: ProofKitRelease;
  workFolderPath: string;
}): Promise<Result<string[], RunReport>> =>
{
  const archiveFilePaths: string[] = [];

  // One after the other, so a fault of the small build archive spares the download of the kit.
  for (const archive of params.release.archives)
  {
    const download = await downloadArchive({
      effects: params.effects,
      archive: archive,
      workFolderPath: params.workFolderPath,
    });

    if (!download.success)
    {
      // The registry may close the archives for part of the day, and a later run copies this kit.
      const level = download.error.code === 'toolchain-unavailable' ? 'warning' : 'error';
      const assetName = buildCompilerProofKitReleaseAssetName(archive);
      const message = `${params.release.tag} is not published for want of ${assetName}: ${download.error.message}`;

      return { success: false, error: { level: level, message: message } };
    }

    archiveFilePaths.push(download.value);
  }

  return { success: true, value: archiveFilePaths };
};

const copyArchivesIntoRelease = async (params: {
  effects: KitPublisherEffects;
  release: ProofKitRelease;
  workFolderPath: string;
}): Promise<RunReport> =>
{
  const downloads = await downloadArchives(params);

  if (!downloads.success)
  {
    return downloads.error;
  }

  return publishVerifiedArchives({
    runGh: params.effects.runGh,
    release: params.release,
    archiveFilePaths: downloads.value,
    bodyFilePath: join(params.workFolderPath, 'release.md'),
  });
};

const publishProofKit = async (effects: KitPublisherEffects, release: ProofKitRelease): Promise<RunReport> =>
{
  const workFolderPath = await mkdtemp(join(tmpdir(), 'rattlebell-kit-publisher-'));

  try
  {
    return await copyArchivesIntoRelease({ effects: effects, release: release, workFolderPath: workFolderPath });
  }
  finally
  {
    await rm(workFolderPath, { recursive: true, force: true });
  }
};

const buildTooLargeReport = (release: ProofKitRelease): RunReport =>
{
  const archiveTexts = listTooLargeArchives(release).map((archive) =>
  {
    return `${buildCompilerProofKitReleaseAssetName(archive)} with ${archive.sizeBytes} bytes`;
  }).join(', ');

  return {
    level: 'warning',
    message:
      `${release.tag} is not published, since GitHub takes no asset of 2 GiB or more: ${archiveTexts}. The registry keeps serving the kit.`,
  };
};

const buildMismatchReport = (tag: string): RunReport =>
{
  return {
    level: 'error',
    message:
      `The published release ${tag} lacks an asset with the name, the size, and the SHA-256 of one of its archives. No run overwrites a published release: find out how the release or the list of the registry changed, then delete the release with its tag, and the next run publishes it anew.`,
  };
};

// The drafts go first, so the draft a kit gets is the only one of its tag, and the copies last, so a slow one delays no
// withdrawal.
const planToSteps = (effects: KitPublisherEffects, plan: ProofKitReleasePlan): RunStep[] =>
{
  return [
    ...plan.draftTagsToDiscard.map((tag): RunStep => () => discardDraft(effects.runGh, tag)),
    ...plan.releaseTagsToWithdraw.map((tag): RunStep => () => withdrawRelease(effects.runGh, tag)),
    ...plan.releasesToPublish.map((release): RunStep => () => publishProofKit(effects, release)),
  ];
};

const toRunEnd = (reports: RunReport[]): KitPublisherRunEnd =>
{
  return reports.some((report) => report.level === 'error') ? 'faulty' : 'complete';
};

// Brings the releases of the proof kits in line with the list of the registry, and writes one line per outcome.
export const publishProofKits = async (effects: KitPublisherEffects): Promise<KitPublisherRunEnd> =>
{
  const plan = await loadReleasePlan(effects);

  if (!plan.success)
  {
    effects.writeLine(formatRunReport(plan.error));

    return toRunEnd([plan.error]);
  }

  const reports = [
    ...plan.value.tooLargeReleases.map(buildTooLargeReport),
    ...plan.value.mismatchedReleaseTags.map(buildMismatchReport),
  ];

  for (const report of reports)
  {
    effects.writeLine(formatRunReport(report));
  }

  // A failed step answers a report and stops no other; only an unexpected throw ends the run early.
  for (const step of planToSteps(effects, plan.value))
  {
    const report = await step();

    effects.writeLine(formatRunReport(report));
    reports.push(report);
  }

  return toRunEnd(reports);
};
