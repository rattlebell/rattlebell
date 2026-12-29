import type { AdvisoryFieldTexts } from '../lib/advisory-fields.ts';

// Of a call that leaves out every field option.
export const noAdvisoryFieldTexts: AdvisoryFieldTexts = {
  summary: null,
  affected: null,
  severity: null,
  details: null,
  aliases: null,
  references: null,
};
