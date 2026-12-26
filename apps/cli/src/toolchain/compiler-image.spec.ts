import { describe, expect, it } from 'vitest';

import { compilerImage } from './compiler-image.ts';

describe('compilerImage', () =>
{
  it('is pinned by a digest alone, since a tag beside it could name another image', () =>
  {
    expect(compilerImage.reference).toMatch(/^[a-z0-9.]+(?:\/[a-z0-9-]+)+@sha256:[0-9a-f]{64}$/u);
  });
});
