import type { OutputReader } from './blocks.ts';

const ISO_DAY_LENGTH = '2026-01-01'.length;

// The day alone for a person, the exact time for everyone else.
export const formatIsoTime = (isoTime: string, reader: Pick<OutputReader, 'form'>): string =>
{
  return reader.form === 'person' ? isoTime.slice(0, ISO_DAY_LENGTH) : isoTime;
};
