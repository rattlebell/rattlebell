import type { VersionDeprecation } from '@rattlebell/contract/package-document';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { OutputReader } from './blocks.ts';

import { toVersionNoticeLine } from '../resolve/foreign-text.ts';

export const DEPRECATED_VERSION_INSTALLS_TEXT = 'A deprecated version still installs as before';

const ISO_DAY_LENGTH = '2026-01-01'.length;

// The day alone for a person, the exact time for everyone else.
export const formatIsoTime = (isoTime: string, reader: OutputReader): string =>
{
  return reader.form === 'person' ? isoTime.slice(0, ISO_DAY_LENGTH) : isoTime;
};

// The label is what the deprecation belongs to, such as `@acme/http 1.2.0`. The words of its author come last, so they
// pass for none of bell.
export const formatDeprecationLine = (label: string, deprecation: VersionDeprecation): string =>
{
  const successorText = deprecation.successor === null
    ? ''
    : `, succeeded by ${formatPackageDisplayName(deprecation.successor)}`;

  return `${label}${successorText}: ${toVersionNoticeLine(deprecation.message)}`;
};
