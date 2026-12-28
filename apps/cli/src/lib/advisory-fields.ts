import type { advisoryFieldOptions } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';
import type { advisoryFieldsSchema } from '@rattlebell/contract/routes/advisories';
import type { z } from 'zod';

import { advisorySeverityChoices, advisorySeveritySchema } from '@rattlebell/contract/advisories';
import {
  ADVISORY_AFFECTED_RANGE_MAX_COUNT,
  ADVISORY_ALIAS_MAX_COUNT,
  ADVISORY_ALIAS_MAX_LENGTH,
  ADVISORY_DETAILS_MAX_LENGTH,
  ADVISORY_REFERENCE_MAX_COUNT,
  ADVISORY_REFERENCE_URL_MAX_LENGTH,
} from '@rattlebell/contract/limits';

import type { CommandOptionValues } from '../command.ts';

import { parseAffectedRanges } from './affected-ranges.ts';
import { buildOptionError, formatNoticeTextFix } from './option-request.ts';
import { quoteShellArgument } from './shell-arguments.ts';

// Each null when the call leaves the option out.
export type AdvisoryFieldTexts = CommandOptionValues<typeof advisoryFieldOptions>;

export type AdvisoryFields = Partial<z.input<typeof advisoryFieldsSchema>>;

export const advisoryOptionFixes: Record<keyof AdvisoryFieldTexts, string> = {
  summary: formatNoticeTextFix('summary'),
  affected:
    `Write at most ${ADVISORY_AFFECTED_RANGE_MAX_COUNT} ranges in ascending order with a gap between two of them, each from its first affected to its first fixed version, such as \`--affected ">=1.0.0 <1.4.2 || >=2.0.0 <2.1.0"\`, then run the command again.`,
  severity: `Write one of ${advisorySeverityChoices} after --severity, then run the command again.`,
  details:
    `Write the details as visible text with at most ${ADVISORY_DETAILS_MAX_LENGTH} characters, on as many lines as it needs, then run the command again.`,
  aliases:
    `Write at most ${ADVISORY_ALIAS_MAX_COUNT} ids of at most ${ADVISORY_ALIAS_MAX_LENGTH} characters each, separated by blanks, such as \`--aliases "CVE-2026-12345"\`, then run the command again.`,
  references:
    `Write at most ${ADVISORY_REFERENCE_MAX_COUNT} https URLs of at most ${ADVISORY_REFERENCE_URL_MAX_LENGTH} characters each, separated by blanks and without a user name or a password, then run the command again.`,
};

const splitAtWhiteSpace = (text: string): string[] =>
{
  return text.split(/\s+/u).filter((word) => word !== '');
};

// The fields of the options a call gives, so a change leaves every other field as it is. The schema of the route judges
// what each one holds.
export const parseAdvisoryFields = (texts: AdvisoryFieldTexts): BellResult<AdvisoryFields> =>
{
  const fields: AdvisoryFields = {};

  if (texts.summary !== null)
  {
    fields.summary = texts.summary;
  }

  if (texts.affected !== null)
  {
    const affected = parseAffectedRanges(texts.affected);

    if (!affected.success)
    {
      return affected;
    }

    fields.affected = affected.value;
  }

  if (texts.severity !== null)
  {
    const severity = advisorySeveritySchema.safeParse(texts.severity);

    if (!severity.success)
    {
      const error = buildOptionError({
        option: 'severity',
        issueMessage: `is not ${advisorySeverityChoices}`,
        fix: advisoryOptionFixes.severity,
      });

      return { success: false, error: error };
    }

    fields.severity = severity.data;
  }

  if (texts.details !== null)
  {
    fields.details = texts.details.trim() === '' ? null : texts.details;
  }

  if (texts.aliases !== null)
  {
    fields.aliases = splitAtWhiteSpace(texts.aliases);
  }

  if (texts.references !== null)
  {
    fields.references = splitAtWhiteSpace(texts.references).map((url) => ({ url: url }));
  }

  return { success: true, value: fields };
};

const formatFreeTextWord = (text: string): string =>
{
  return text.trim() === '' ? quoteShellArgument('') : '<text>';
};

const formatListWord = (text: string): string =>
{
  return quoteShellArgument(splitAtWhiteSpace(text).join(' '));
};

const fieldWordFormats: Record<keyof AdvisoryFieldTexts, (text: string) => string> = {
  summary: formatFreeTextWord,
  affected: formatListWord,
  severity: quoteShellArgument,
  details: formatFreeTextWord,
  aliases: formatListWord,
  references: formatListWord,
};

// Object.keys widens the keys of the table to string; the table holds no other key.
const fieldNames = Object.keys(fieldWordFormats) as (keyof AdvisoryFieldTexts)[];

// The options as an error names them to run the call again. A free text stays a placeholder, since repeating it would
// need the quoting of the user's shell.
export const formatAdvisoryFieldWords = (texts: AdvisoryFieldTexts): string[] =>
{
  return fieldNames.flatMap((name) =>
  {
    const text = texts[name];

    return text === null ? [] : [`--${name}`, fieldWordFormats[name](text)];
  });
};
