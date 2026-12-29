import type { CapabilitiesResult } from '../resolve/capabilities/capability-list.ts';
import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { Block, OutputReader } from './blocks.ts';

export const listCapabilitiesBlocks = (_result: CapabilitiesResult, _reader: OutputReader): Block[] =>
{
  throw new Error('Not built yet.');
};

// What a review says after the install; empty where every package was read and none gained something.
export const listCapabilityReviewBlocks = (_review: CapabilityReview, _reader: OutputReader): Block[] =>
{
  throw new Error('Not built yet.');
};

// The one line before the files of the project are written; null where nothing was gained.
export const formatCapabilityNotice = (_review: CapabilityReview): string | null =>
{
  throw new Error('Not built yet.');
};
