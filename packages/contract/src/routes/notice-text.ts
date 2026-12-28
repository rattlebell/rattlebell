import { z } from 'zod';

import { VERSION_NOTICE_MESSAGE_MAX_LENGTH } from '../limits.ts';
import { versionNoticeRefusedCharacters } from '../package-document.ts';

// Each refusal ends a sentence that starts with what was refused, such as `The option --message`. The joiners and the
// variation selectors a text may hold show nothing on their own.
export const buildNoticeTextSchema = (params: {
  maxLength: number;
  refusedCharacters: RegExp;
  // What a text with one of the refused characters is told.
  refusal: string;
}): z.ZodString =>
{
  return z.string()
    .trim()
    .max(params.maxLength, `is longer than ${params.maxLength} characters`)
    .refine((text) => text.search(params.refusedCharacters) === -1, { error: params.refusal, abort: true })
    .regex(/[^\s\p{Default_Ignorable_Code_Point}]/u, 'holds no visible character');
};

// The message of a yank, a deprecation, or an advisory, which is its summary: one line of visible text.
export const versionNoticeMessageSchema = buildNoticeTextSchema({
  maxLength: VERSION_NOTICE_MESSAGE_MAX_LENGTH,
  refusedCharacters: versionNoticeRefusedCharacters,
  refusal: 'holds a line break, a control character, or a character that shows nothing',
});
