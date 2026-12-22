import { describe, expect, it } from 'vitest';

import { formatErrorText } from './format-error.ts';

describe('formatErrorText', () =>
{
  it('writes the message, then the fix under its heading', () =>
  {
    const text = formatErrorText({
      code: 'docker-not-running',
      message: 'Docker does not answer.',
      fix: 'Start Docker, then run `bell check` again.',
    });

    expect(text).toBe(`Docker does not answer.

Fix prompt for an agent:
Start Docker, then run \`bell check\` again.`);
  });
});
