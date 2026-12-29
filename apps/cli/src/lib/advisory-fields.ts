import type { AdvisorySeverity } from '@rattlebell/contract/advisories';
import type { advisoryFieldOptions } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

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

// In the form of the request, before its schema judged them.
export type ParsedAdvisoryFields = Partial<Record<keyof AdvisoryFieldTexts, unknown>>;

type AdvisoryFieldOption = {
  // Refuses only a text that has no form in the request.
  parse: (text: string) => BellResult<unknown>;
  // The value as an error names it to run the call again.
  formatWord: (text: string) => string;
  // For a value the schema of the route refuses.
  fix: string;
};

const splitAtWhiteSpace = (text: string): string[] =>
{
  return text.split(/\s+/u).filter((word) => word !== '');
};

const keepText = (text: string): BellResult<string> =>
{
  return { success: true, value: text };
};

// A free text stays a placeholder, since repeating it would need the quoting of the user's shell.
const formatFreeTextWord = (text: string): string =>
{
  return text.trim() === '' ? quoteShellArgument('') : '<text>';
};

const formatListWord = (text: string): string =>
{
  return quoteShellArgument(splitAtWhiteSpace(text).join(' '));
};

const fieldOptions: Record<keyof AdvisoryFieldTexts, AdvisoryFieldOption> = {
  summary: {
    parse: keepText,
    formatWord: formatFreeTextWord,
    fix: formatNoticeTextFix('summary'),
  },
  affected: {
    parse: parseAffectedRanges,
    formatWord: formatListWord,
    fix:
      `Write at most ${ADVISORY_AFFECTED_RANGE_MAX_COUNT} ranges in ascending order with a gap between two of them, each from its first affected to its first fixed version, such as \`--affected ">=1.0.0 <1.4.2 || >=2.0.0 <2.1.0"\`, then run the command again.`,
  },
  severity: {
    parse: keepText,
    formatWord: quoteShellArgument,
    fix: `Write one of ${advisorySeverityChoices} after --severity, then run the command again.`,
  },
  details: {
    parse: (text) => ({ success: true, value: text.trim() === '' ? null : text }),
    formatWord: formatFreeTextWord,
    fix:
      `Write the details as visible text with at most ${ADVISORY_DETAILS_MAX_LENGTH} characters, on as many lines as it needs, then run the command again.`,
  },
  aliases: {
    parse: (text) => ({ success: true, value: splitAtWhiteSpace(text) }),
    formatWord: formatListWord,
    fix:
      `Write at most ${ADVISORY_ALIAS_MAX_COUNT} ids of at most ${ADVISORY_ALIAS_MAX_LENGTH} characters each, separated by blanks, such as \`--aliases "CVE-2026-12345"\`, then run the command again.`,
  },
  references: {
    parse: (text) => ({ success: true, value: splitAtWhiteSpace(text).map((url) => ({ url: url })) }),
    formatWord: formatListWord,
    fix:
      `Write at most ${ADVISORY_REFERENCE_MAX_COUNT} https URLs of at most ${ADVISORY_REFERENCE_URL_MAX_LENGTH} characters each, separated by blanks and without a user name or a password, then run the command again.`,
  },
};

// Object.keys widens the keys of the table to string; the table holds no other key.
const fieldNames = Object.keys(fieldOptions) as (keyof AdvisoryFieldTexts)[];

export const advisoryOptionFixes: Record<string, string> = Object.fromEntries(
  fieldNames.map((name) => [name, fieldOptions[name].fix]),
);

// The fields of the options a call gives, so a change leaves every other field as it is. Only the syntax of the ranges
// is judged here; the schema of the route judges what each field holds, the severity included.
export const parseAdvisoryFields = (texts: AdvisoryFieldTexts): BellResult<ParsedAdvisoryFields> =>
{
  const fields: ParsedAdvisoryFields = {};

  for (const name of fieldNames)
  {
    const text = texts[name];

    if (text === null)
    {
      continue;
    }

    const field = fieldOptions[name].parse(text);

    if (!field.success)
    {
      return field;
    }

    fields[name] = field.value;
  }

  return { success: true, value: fields };
};

// For a command that takes a severity without filing an advisory, so no schema of a route judges it.
export const parseSeverityOption = (text: string): BellResult<AdvisorySeverity> =>
{
  const severity = advisorySeveritySchema.safeParse(text);

  if (severity.success)
  {
    return { success: true, value: severity.data };
  }

  return {
    success: false,
    error: buildOptionError({
      option: 'severity',
      issueMessage: severity.error.issues.map((issue) => issue.message).join(', '),
      fix: fieldOptions.severity.fix,
    }),
  };
};

// The options as an error names them to run the call again.
export const formatAdvisoryFieldWords = (texts: AdvisoryFieldTexts): string[] =>
{
  return fieldNames.flatMap((name) =>
  {
    const text = texts[name];

    return text === null ? [] : [`--${name}`, fieldOptions[name].formatWord(text)];
  });
};
