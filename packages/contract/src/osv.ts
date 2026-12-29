import { z } from 'zod';

import type { Advisory, AffectedRange } from './advisories.ts';

import { advisorySeveritySchema } from './advisories.ts';
import { PRODUCTION_ORIGIN } from './site.ts';

// The version of the OSV schema the documents follow, https://ossf.github.io/osv-schema/.
const OSV_SCHEMA_VERSION = '1.9.3';
// The mark of an id of a database the OSV schema does not list. It goes once the schema lists the prefix of ours.
const UNLISTED_DATABASE_MARK = 'x_';
// What OSV writes for a range that starts at the first version.
const FIRST_VERSION_EVENT = '0';

const osvEventSchema = z.union([z.object({ introduced: z.string() }), z.object({ fixed: z.string() })]);

type OsvEvent = z.infer<typeof osvEventSchema>;

// The fields of an OSV document the registry writes; the format knows more.
export const osvDocumentSchema = z.object({
  schema_version: z.string(),
  id: z.string(),
  modified: z.iso.datetime(),
  published: z.iso.datetime(),
  withdrawn: z.iso.datetime().optional(),
  aliases: z.array(z.string()),
  summary: z.string(),
  details: z.string().optional(),
  // OSV takes a package only with an ecosystem of its fixed list, which holds none for Rattle. So the entry leaves the
  // package out and names it in database_specific, as curl does.
  affected: z.array(z.object({
    ranges: z.array(z.object({ type: z.literal('SEMVER'), events: z.array(osvEventSchema) })),
    database_specific: z.object({ registry: z.string(), package: z.string() }),
  })),
  references: z.array(z.object({ type: z.literal('WEB'), url: z.string() })),
  // The severity of OSV itself takes no word, only a CVSS vector.
  database_specific: z.object({ severity: advisorySeveritySchema }),
});

export type OsvDocument = z.infer<typeof osvDocumentSchema>;

const listRangeEvents = (range: AffectedRange): OsvEvent[] =>
{
  const introducedEvent = { introduced: range.introduced ?? FIRST_VERSION_EVENT };

  return range.fixed === null ? [introducedEvent] : [introducedEvent, { fixed: range.fixed }];
};

export const toOsvDocument = (advisory: Advisory): OsvDocument =>
{
  const document: OsvDocument = {
    schema_version: OSV_SCHEMA_VERSION,
    id: `${UNLISTED_DATABASE_MARK}${advisory.id}`,
    modified: advisory.changedAt,
    published: advisory.publishedAt,
    aliases: advisory.aliases,
    summary: advisory.summary,
    affected: [{
      ranges: [{ type: 'SEMVER', events: advisory.affected.flatMap(listRangeEvents) }],
      database_specific: { registry: PRODUCTION_ORIGIN, package: advisory.name },
    }],
    references: advisory.references.map((reference) => ({ type: 'WEB', url: reference.url })),
    database_specific: { severity: advisory.severity },
  };

  if (advisory.details !== null)
  {
    document.details = advisory.details;
  }

  if (advisory.withdrawnAt !== null)
  {
    document.withdrawn = advisory.withdrawnAt;
  }

  return document;
};
