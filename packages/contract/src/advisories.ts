import { z } from 'zod';

import type { Version } from './versions.ts';

import { formatChoices } from './format-choices.ts';
import { packageNameSchema } from './names.ts';
import { compareVersions, versionSchema } from './versions.ts';

// The registry gives each id and alone decides what follows the prefix, such as RATTLEBELL-2026-0001.
export const advisoryIdSchema = z.string().regex(/^RATTLEBELL-[A-Za-z0-9-]{1,40}$/u).brand<'AdvisoryId'>();

export type AdvisoryId = z.infer<typeof advisoryIdSchema>;

// The least severe first. A further statement of severity, such as a CVSS vector, adds a field of the advisory, never a
// value of this list: an older bell refuses a value it does not know.
export const advisorySeverities = ['low', 'medium', 'high', 'critical'] as const;

// Such as "low, medium, high, or critical".
export const advisorySeverityChoices = formatChoices(advisorySeverities);

export const advisorySeveritySchema = z.enum(advisorySeverities, `is not ${advisorySeverityChoices}`);

export type AdvisorySeverity = z.infer<typeof advisorySeveritySchema>;

// For a sort that puts the least severe first.
export const compareSeverities = (left: AdvisorySeverity, right: AdvisorySeverity): number =>
{
  return advisorySeverities.indexOf(left) - advisorySeverities.indexOf(right);
};

// The versions from introduced on that precede fixed. A prerelease between the two is one of them, unlike in a range of
// rangeSchema, since it holds the weakness as well.
export const affectedRangeSchema = z.object({
  // null when the first version of the package is affected already.
  introduced: versionSchema.nullable(),
  // The first version without the weakness, null while there is none: every later version is then affected too.
  fixed: versionSchema.nullable(),
});

export type AffectedRange = z.infer<typeof affectedRangeSchema>;

// What a reader of the registry knows of an advisory. No text is bound here, since one refused text would hide the whole
// advisory: the routes that file and change it hold the rules, and a reader takes the refused characters out of what it
// shows.
export const advisorySchema = z.object({
  id: advisoryIdSchema,
  name: packageNameSchema,
  // One line.
  summary: z.string(),
  // null when the summary says it all.
  details: z.string().nullable(),
  affected: z.array(affectedRangeSchema),
  severity: advisorySeveritySchema,
  // The ids of the same weakness elsewhere, such as a CVE.
  aliases: z.array(z.string()),
  references: z.array(z.object({ url: z.string() })),
  publishedAt: z.iso.datetime(),
  // The last filing, change, or withdrawal, so never before publishedAt or withdrawnAt.
  changedAt: z.iso.datetime(),
  // null while the advisory stands. A withdrawn one stays readable and reaches no version any more.
  withdrawnAt: z.iso.datetime().nullable(),
});

export type Advisory = z.infer<typeof advisorySchema>;

const isVersionInRange = (version: Version, range: AffectedRange): boolean =>
{
  const isIntroduced = range.introduced === null || compareVersions(range.introduced, version) <= 0;
  const isFixed = range.fixed !== null && compareVersions(range.fixed, version) <= 0;

  return isIntroduced && !isFixed;
};

// The one rule of whether an advisory reaches a version; null when no range holds it.
export const findAffectedRange = (affected: AffectedRange[], version: Version): AffectedRange | null =>
{
  return affected.find((range) => isVersionInRange(version, range)) ?? null;
};

export const listAffectedVersions = (affected: AffectedRange[], versions: Version[]): Version[] =>
{
  return versions.filter((version) => findAffectedRange(affected, version) !== null);
};
