import { z } from 'zod';

import type { AffectedRange } from '../advisories.ts';

import { advisoryIdSchema, advisorySchema, advisorySeveritySchema, affectedRangeSchema } from '../advisories.ts';
import {
  ADVISORY_AFFECTED_RANGE_MAX_COUNT,
  ADVISORY_ALIAS_MAX_COUNT,
  ADVISORY_ALIAS_MAX_LENGTH,
  ADVISORY_DETAILS_MAX_LENGTH,
  ADVISORY_REFERENCE_MAX_COUNT,
  ADVISORY_REFERENCE_URL_MAX_LENGTH,
} from '../limits.ts';
import { packageNameSchema } from '../names.ts';
import { osvDocumentSchema } from '../osv.ts';
import { multilineNoticeRefusedCharacters } from '../package-document.ts';
import { compareVersions } from '../versions.ts';
import { buildNoticeTextSchema, versionNoticeMessageSchema } from './notice-text.ts';
import { packageListingCursorSchema } from './packages.ts';

import type { RouteGroup } from './entry.ts';

// Each refusal of a field ends a sentence that starts with what was refused, such as `The option --details`.
const advisoryDetailsSchema = z.string()
  .overwrite((text) => text.replaceAll('\r\n', '\n'))
  .pipe(buildNoticeTextSchema({
    maxLength: ADVISORY_DETAILS_MAX_LENGTH,
    refusedCharacters: multilineNoticeRefusedCharacters,
    refusal: 'holds a control character or a character that shows nothing',
  }));

const isRangeAscending = (range: AffectedRange): boolean =>
{
  return range.introduced === null || range.fixed === null || compareVersions(range.introduced, range.fixed) < 0;
};

// Two ranges that touch would call the first fixed version of one affected again.
const isRangeBehind = (range: AffectedRange, previous: AffectedRange): boolean =>
{
  return previous.fixed !== null && range.introduced !== null && compareVersions(previous.fixed, range.introduced) < 0;
};

const affectedRangesSchema = z.array(affectedRangeSchema)
  .min(1, 'holds no range')
  .max(ADVISORY_AFFECTED_RANGE_MAX_COUNT, `holds more than ${ADVISORY_AFFECTED_RANGE_MAX_COUNT} ranges`)
  .refine(
    (ranges) => ranges.every(isRangeAscending),
    { error: 'holds a range that ends at or before its first version', abort: true },
  )
  .refine(
    (ranges) => ranges.slice(1).every((range, index) => isRangeBehind(range, ranges[index] ?? range)),
    'holds ranges that overlap, touch, or stand in no ascending order',
  );

// The characters of an OSV id.
const advisoryAliasSchema = z.string()
  .max(ADVISORY_ALIAS_MAX_LENGTH, `holds an id longer than ${ADVISORY_ALIAS_MAX_LENGTH} characters`)
  .regex(/^[A-Za-z0-9:_.-]+$/u, 'holds an id with a character that is no letter, no digit, and none of : _ . -');

const hasNoLogin = (text: string): boolean =>
{
  const url = new URL(text);

  return url.username === '' && url.password === '';
};

// The characters of RFC 3986, so a URL holds neither a blank nor a character that passes for another one. A login in
// front of the host makes a URL look like one of another host. URL.canParse skips further slashes in front of the host,
// so the expression refuses them.
const advisoryReferenceUrlSchema = z.string()
  .max(ADVISORY_REFERENCE_URL_MAX_LENGTH, `holds a URL longer than ${ADVISORY_REFERENCE_URL_MAX_LENGTH} characters`)
  .refine(
    (text) => /^https:\/\/(?!\/)[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/u.test(text) && URL.canParse(text),
    { error: 'holds a text that is no https URL', abort: true },
  )
  .refine(hasNoLogin, 'holds a URL with a user name or a password');

// Everything the author of an advisory writes. It holds no default and no rule across fields, because a change takes
// these fields through partial(), which would fill in the one and refuse the other.
export const advisoryFieldsSchema = z.object({
  summary: versionNoticeMessageSchema,
  details: advisoryDetailsSchema.nullable(),
  affected: affectedRangesSchema,
  severity: advisorySeveritySchema,
  aliases: z.array(advisoryAliasSchema)
    .max(ADVISORY_ALIAS_MAX_COUNT, `holds more than ${ADVISORY_ALIAS_MAX_COUNT} ids`),
  references: z.array(z.object({ url: advisoryReferenceUrlSchema }))
    .max(ADVISORY_REFERENCE_MAX_COUNT, `holds more than ${ADVISORY_REFERENCE_MAX_COUNT} URLs`),
});

export type AdvisoryFields = z.infer<typeof advisoryFieldsSchema>;

// Whoever may yank a version of the package may file an advisory for it, change it, and withdraw it, and the registry may
// let its operator do so for every package. Everyone may read. advisory-not-found says that the registry holds no
// advisory of the id; not-found on a route by id says that the registry has no such route.
export const advisoriesRoutes = {
  // Public at once. The registry gives the id and the times. version-unsatisfied says that the ranges reach no version of
  // the package, published or unpublished, as listAffectedVersions answers it, so nothing was filed. Each call files an
  // advisory of its own, so no client repeats one whose answer got lost.
  fileAdvisory: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/advisories',
    accepts: ['session', 'cli'],
    request: advisoryFieldsSchema.extend({ name: packageNameSchema }),
    response: advisorySchema,
  },
  // Every advisory of the package, the withdrawn ones included, the one published last first.
  listPackageAdvisories: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/advisories',
    accepts: [],
    request: z.object({ name: packageNameSchema, cursor: packageListingCursorSchema }),
    response: z.object({ advisories: z.array(advisorySchema), nextCursor: z.string().nullable() }),
  },
  getAdvisory: {
    kind: 'json',
    method: 'GET',
    path: '/advisories/:id',
    accepts: [],
    request: z.object({ id: advisoryIdSchema }),
    response: advisorySchema,
  },
  // What toOsvDocument gives for the advisory, for the tools that read OSV.
  getAdvisoryOsvDocument: {
    kind: 'json',
    method: 'GET',
    path: '/advisories/:id/osv',
    accepts: [],
    request: z.object({ id: advisoryIdSchema }),
    response: osvDocumentSchema,
  },
  // Sets the fields the request names and leaves every other one as it is; null or an empty list clears a field. A
  // withdrawn advisory takes a change too, so its summary can say why it was withdrawn. version-unsatisfied stands for
  // new ranges as in fileAdvisory.
  changeAdvisory: {
    kind: 'json',
    method: 'POST',
    path: '/advisories/:id',
    accepts: ['session', 'cli'],
    request: advisoryFieldsSchema.partial().extend({ id: advisoryIdSchema }).refine(
      (request) => Object.entries(request).some(([field, value]) => field !== 'id' && value !== undefined),
      'names no field to change',
    ),
    response: advisorySchema,
  },
  // Takes the advisory back for good, which stays readable. A second withdrawal keeps the time of the first.
  withdrawAdvisory: {
    kind: 'json',
    method: 'POST',
    path: '/advisories/:id/withdrawal',
    accepts: ['session', 'cli'],
    request: z.object({ id: advisoryIdSchema }),
    response: advisorySchema,
  },
} satisfies RouteGroup;
