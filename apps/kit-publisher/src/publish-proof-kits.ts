import type { RegistryClient } from '@rattlebell/contract/client';
import type { Result } from '@rattlebell/contract/errors';
import type { ListedProofKit } from '@rattlebell/contract/toolchains';

import type { RunGh } from './gh.ts';
import type { ProofKitReleasePlan } from './release-plan.ts';
import type { RunReport } from './run-report.ts';

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { toErrorMessage } from '@rattlebell/archive/error-message';
import { proofKitArchiveRules } from '@rattlebell/archive/proof-kit-rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import {
  buildProofKitReleaseAssetName,
  buildProofKitReleaseTag,
  isProofKitReleaseAsset,
} from '@rattlebell/contract/registry-layout';
import { PUBLIC_REPOSITORY } from '@rattlebell/contract/site';
import { listProofKits } from '@rattlebell/contract/toolchains';

import { loadRepositoryReleases } from './gh.ts';
import { planProofKitReleases } from './release-plan.ts';
import { buildReleaseBody, buildReleaseTitle } from './release-text.ts';
import { formatRunReport } from './run-report.ts';

const repository = `${PUBLIC_REPOSITORY.owner}/${PUBLIC_REPOSITORY.name}`;

export type KitPublisherEffects = {
  registry: Pick<RegistryClient, 'toolchains' | 'fetchProofKitArchive'>;
  runGh: RunGh;
  writeLine: (line: string) => void;
};

// Faulty once anything was reported as an error, which ends the run red.
export type KitPublisherRunEnd = 'complete' | 'faulty';

type RunStep = () => Promise<RunReport>;

// Every delete of the run stands on this plan, so it exists only once the list of the registry answered and parsed.
const loadReleasePlan = async (effects: KitPublisherEffects): Promise<Result<ProofKitReleasePlan, string>> =>
{
  const list = await effects.registry.toolchains.listToolchains({});

  if (!list.success)
  {
    return { success: false, error: `The list of toolchains did not load: ${list.error.message}` };
  }

  // The registry never withdraws every toolchain at once, so an empty list is a fault of it.
  if (list.value.toolchains.length === 0)
  {
    return { success: false, error: 'The registry lists no toolchain at all, so this run changes no release.' };
  }

  const kits = listProofKits(list.value.toolchains);

  try
  {
    const releases = await loadRepositoryReleases(effects.runGh, repository);

    return { success: true, value: planProofKitReleases({ kits: kits, releases: releases }) };
  }
  catch (e)
  {
    return { success: false, error: `The releases of ${repository} did not load: ${toErrorMessage(e)}` };
  }
};

const discardDraft = async (runGh: RunGh, tag: string): Promise<RunReport> =>
{
  // No --cleanup-tag, since the tag of a draft does not exist yet.
  await runGh(['release', 'delete', tag, '--repo', repository, '--yes']);

  return { level: 'info', message: `Discarded the draft ${tag}, which an earlier run left.` };
};

const withdrawRelease = async (runGh: RunGh, tag: string): Promise<RunReport> =>
{
  await runGh(['release', 'delete', tag, '--repo', repository, '--yes', '--cleanup-tag']);

  return { level: 'info', message: `Withdrew the release ${tag}, whose kit the registry no longer lists.` };
};

// Every call of gh names a release by its tag alone, so the draft must also be the only release of the tag.
const hasVerifiedDraft = async (runGh: RunGh, kit: ListedProofKit): Promise<boolean> =>
{
  const tag = buildProofKitReleaseTag(kit);
  const releases = await loadRepositoryReleases(runGh, repository);
  const [release, ...otherReleases] = releases.filter((candidate) => candidate.tag === tag);

  return release !== undefined
    && otherReleases.length === 0
    && release.isDraft
    && release.assets.some((asset) => isProofKitReleaseAsset(kit, asset));
};

const publishVerifiedArchive = async (params: {
  runGh: RunGh;
  kit: ListedProofKit;
  archiveFilePath: string;
  bodyFilePath: string;
}): Promise<RunReport> =>
{
  const tag = buildProofKitReleaseTag(params.kit);

  await writeFile(params.bodyFilePath, buildReleaseBody(params.kit));
  await params.runGh([
    'release',
    'create',
    tag,
    params.archiveFilePath,
    '--repo',
    repository,
    '--draft',
    '--latest=false',
    '--title',
    buildReleaseTitle(params.kit),
    '--notes-file',
    params.bodyFilePath,
  ]);

  if (!(await hasVerifiedDraft(params.runGh, params.kit)))
  {
    return {
      level: 'error',
      message:
        `GitHub holds no single draft ${tag} with the name, the size, and the SHA-256 of the kit, so it stays unpublished; the next run makes it anew.`,
    };
  }

  await params.runGh(['release', 'edit', tag, '--repo', repository, '--draft=false', '--latest=false']);

  return { level: 'info', message: `Published ${tag}.` };
};

const copyKitIntoRelease = async (params: {
  effects: KitPublisherEffects;
  kit: ListedProofKit;
  workFolderPath: string;
}): Promise<RunReport> =>
{
  const tag = buildProofKitReleaseTag(params.kit);
  const answer = await params.effects.registry.fetchProofKitArchive(params.kit);

  if (!answer.success)
  {
    // The registry may close the kits for part of the day, and a later run copies this one.
    const level = answer.error.code === 'proof-kit-unavailable' ? 'warning' : 'error';

    return { level: level, message: `${tag} is not published: ${answer.error.message}` };
  }

  if (answer.value.body === null)
  {
    return { level: 'error', message: `${tag} is not published: the registry answered without a body.` };
  }

  const archiveFilePath = join(params.workFolderPath, buildProofKitReleaseAssetName(params.kit));
  const spooled = await spoolVerifiedArchive({
    stream: Readable.fromWeb(answer.value.body),
    archiveFilePath: archiveFilePath,
    expectedIntegrity: params.kit.proofKitIntegrity,
    expectedSizeBytes: params.kit.sizeBytes,
    rules: proofKitArchiveRules,
  });

  if (!spooled.success)
  {
    return { level: 'error', message: `${tag} is not published: ${spooled.error.message}` };
  }

  return publishVerifiedArchive({
    runGh: params.effects.runGh,
    kit: params.kit,
    archiveFilePath: archiveFilePath,
    bodyFilePath: join(params.workFolderPath, 'release.md'),
  });
};

const publishProofKit = async (effects: KitPublisherEffects, kit: ListedProofKit): Promise<RunReport> =>
{
  const workFolderPath = await mkdtemp(join(tmpdir(), 'rattlebell-kit-publisher-'));

  try
  {
    return await copyKitIntoRelease({ effects: effects, kit: kit, workFolderPath: workFolderPath });
  }
  finally
  {
    await rm(workFolderPath, { recursive: true, force: true });
  }
};

const planToReports = (plan: ProofKitReleasePlan): RunReport[] =>
{
  const tooLargeReports = plan.tooLargeKits.map((kit): RunReport =>
  {
    const tag = buildProofKitReleaseTag(kit);

    return {
      level: 'warning',
      message:
        `${tag} is not published: its ${kit.sizeBytes} bytes are more than an asset of GitHub holds, so the registry keeps serving it.`,
    };
  });
  const mismatchReports = plan.mismatchedReleaseTags.map((tag): RunReport =>
  {
    return {
      level: 'error',
      message:
        `The published release ${tag} holds no asset with the name, the size, and the SHA-256 of its kit. No run overwrites a published release: find out how it changed, then delete it with its tag, and the next run publishes it anew.`,
    };
  });

  return [...tooLargeReports, ...mismatchReports];
};

// The drafts go first, so the draft a kit gets is the only one of its tag, and the copies last, so a slow one delays no
// withdrawal.
const planToSteps = (effects: KitPublisherEffects, plan: ProofKitReleasePlan): RunStep[] =>
{
  return [
    ...plan.draftTagsToDiscard.map((tag): RunStep => () => discardDraft(effects.runGh, tag)),
    ...plan.releaseTagsToWithdraw.map((tag): RunStep => () => withdrawRelease(effects.runGh, tag)),
    ...plan.kitsToPublish.map((kit): RunStep => () => publishProofKit(effects, kit)),
  ];
};

// One failed step stops no other.
const attemptStep = async (step: RunStep): Promise<RunReport> =>
{
  try
  {
    return await step();
  }
  catch (e)
  {
    return { level: 'error', message: toErrorMessage(e) };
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

  const reports = planToReports(plan.value);

  for (const report of reports)
  {
    effects.writeLine(formatRunReport(report));
  }

  for (const step of planToSteps(effects, plan.value))
  {
    const report = await attemptStep(step);

    effects.writeLine(formatRunReport(report));
    reports.push(report);
  }

  return reports.some((report) => report.level === 'error') ? 'faulty' : 'complete';
};
