import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { listVersionsBetween } from './versions-between.ts';

describe('listVersionsBetween', () =>
{
  const entries = ['2.0.0', '1.2.0', '1.0.0', '3.0.0', '1.10.0'].map((version) =>
  {
    return { version: versionSchema.parse(version) };
  });

  it.each([
    { title: 'up', from: '1.0.0', to: '2.0.0', between: ['1.2.0', '1.10.0'] },
    { title: 'down', from: '3.0.0', to: '1.0.0', between: ['2.0.0', '1.10.0', '1.2.0'] },
    { title: 'between one version and itself', from: '2.0.0', to: '2.0.0', between: [] },
  ])('lists those strictly between, on the way $title', ({ from, to, between }) =>
  {
    const listed = listVersionsBetween(entries, { from: versionSchema.parse(from), to: versionSchema.parse(to) });

    expect(listed.map(({ version }) => version)).toEqual(between);
  });
});
