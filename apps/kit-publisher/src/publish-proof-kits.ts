import type { RegistryClient } from '@rattlebell/contract/client';
import type { Result } from '@rattlebell/contract/errors';
import type { ListedCompilerArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { RunGh } from './gh.ts';
import type { ProofKitRelease, ProofKitReleasePlan } from './release-plan.ts';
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

// What a run reports before its steps, and the steps it then takes.
type RunCourse = {
  reports: RunReport[];
  steps: RunStep[];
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
const loadReleasePlan = async (effects: KitPublisherEffects): Promise<Result<ProofKitReleasePlan, string>> =>
{
  const toolchains = await loadListedToolchains(effects);

  if (!toolchains.success)
  {
    return toolchains;
  }

  const releases = await loadRepositoryReleases(effects.runGh, repository);

  if (!releases.success)
  {
    return { success: false, error: `The releases of ${repository} did not load: ${releases.error}` };
  }

  return { success: true, value: planProofKitReleases({ toolchains: toolchains.value, releases: releases.value }) };
};

const discardDraft = async (runGh: RunGh, tag: string): Promise<RunReport> =>
{
  // No --cleanup-tag, since the tag of a draft does not exist yet.
  const deletion = await runGh(['release', 'delete', tag, '--repo', repository, '--yes']);

  if (!deletion.success)
  {
    return { level: 'error', message: deletion.error };
  }

  return { level: 'info', message: `Discarded the draft ${tag}, which an earlier run left.` };
};

const withdrawRelease = async (runGh: RunGh, tag: string): Promise<RunReport> =>
{
  const deletion = await runGh(['release', 'delete', tag, '--repo', repository, '--yes', '--cleanup-tag']);

  if (!deletion.success)
  {
    return { level: 'error', message: deletion.error };
  }

  return { level: 'info', message: `Withdrew the release ${tag}, whose kit the registry no longer lists.` };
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
  const tag = params.release.tag;

  await writeFile(params.bodyFilePath, buildReleaseBody(params.release));

  const creation = await params.runGh([
    'release',
    'create',
    tag,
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
        `GitHub holds no single draft ${tag} with the name, the size, and the SHA-256 of each of its archives, so it stays unpublished; the next run makes it anew.`,
    };
  }

  const publication = await params.runGh([
    'release',
    'edit',
    tag,
    '--repo',
    repository,
    '--draft=false',
    '--latest=false',
  ]);

  if (!publication.success)
  {
    return { level: 'error', message: publication.error };
  }

  return { level: 'info', message: `Published ${tag}.` };
};

// Answers the path of the verified file, or the report of why the release is not published.
const downloadArchive = async (params: {
  effects: KitPublisherEffects;
  tag: string;
  archive: ListedCompilerArchive;
  workFolderPath: string;
}): Promise<Result<string, RunReport>> =>
{
  const assetName = buildCompilerProofKitReleaseAssetName(params.archive);
  const messageStart = `${params.tag} is not published for want of ${assetName}:`;
  const answer = await params.effects.registry.fetchCompilerArchive(params.archive);

  if (!answer.success)
  {
    // The registry may close the archives for part of the day, and a later run copies this kit.
    const level = answer.error.code === 'toolchain-unavailable' ? 'warning' : 'error';

    return { success: false, error: { level: level, message: `${messageStart} ${answer.error.message}` } };
  }

  const stream = toArchiveStream({ response: answer.value, archiveText: `the archive ${assetName}` });

  if (!stream.success)
  {
    return { success: false, error: { level: 'error', message: `${messageStart} ${stream.error.message}` } };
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
    return { success: false, error: { level: 'error', message: `${messageStart} ${spooled.error.message}` } };
  }

  return { success: true, value: archiveFilePath };
};

const copyArchivesIntoRelease = async (params: {
  effects: KitPublisherEffects;
  release: ProofKitRelease;
  workFolderPath: string;
}): Promise<RunReport> =>
{
  const archiveFilePaths: string[] = [];

  // One after the other, so a fault of the small build archive spares the download of the kit.
  for (const archive of params.release.archives)
  {
    const download = await downloadArchive({
      effects: params.effects,
      tag: params.release.tag,
      archive: archive,
      workFolderPath: params.workFolderPath,
    });

    if (!download.success)
    {
      return download.error;
    }

    archiveFilePaths.push(download.value);
  }

  return publishVerifiedArchives({
    runGh: params.effects.runGh,
    release: params.release,
    archiveFilePaths: archiveFilePaths,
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
const planToCourse = (effects: KitPublisherEffects, plan: ProofKitReleasePlan): RunCourse =>
{
  switch (plan.kind)
  {
    case 'before-first-import':
      return {
        reports: [{
          level: 'warning',
          message: 'The registry lists no imported toolchain yet, so this run changes no release.',
        }],
        steps: [],
      };
    case 'untrusted-list':
      return {
        reports: [{
          level: 'error',
          message:
            `The registry lists no imported toolchain, but ${repository} holds a release of a proof kit, so the list is at fault and this run changes no release.`,
        }],
        steps: [],
      };
    case 'changes':
      return {
        reports: [
          ...plan.tooLargeReleases.map(buildTooLargeReport),
          ...plan.mismatchedReleaseTags.map(buildMismatchReport),
        ],
        steps: [
          ...plan.draftTagsToDiscard.map((tag): RunStep => () => discardDraft(effects.runGh, tag)),
          ...plan.releaseTagsToWithdraw.map((tag): RunStep => () => withdrawRelease(effects.runGh, tag)),
          ...plan.releasesToPublish.map((release): RunStep => () => publishProofKit(effects, release)),
        ],
      };
  }
};

// Brings the releases of the proof kits in line with the list of the registry, and writes one line per outcome.
export const publishProofKits = async (effects: KitPublisherEffects): Promise<KitPublisherRunEnd> =>
{
  const plan = await loadReleasePlan(effects);

  if (!plan.success)
  {
    effects.writeLine(formatRunReport({ level: 'error', message: plan.error }));

    return 'faulty';
  }

  const course = planToCourse(effects, plan.value);
  const reports = [...course.reports];

  for (const report of reports)
  {
    effects.writeLine(formatRunReport(report));
  }

  // A failed step answers a report and stops no other; only an unexpected throw ends the run early.
  for (const step of course.steps)
  {
    const report = await step();

    effects.writeLine(formatRunReport(report));
    reports.push(report);
  }

  return reports.some((report) => report.level === 'error') ? 'faulty' : 'complete';
};
