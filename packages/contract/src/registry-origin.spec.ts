import { describe, expect, it } from 'vitest';

import { findRegistryOrigin } from './registry-origin.ts';

describe('findRegistryOrigin', () =>
{
  it.each([
    { text: 'https://rattlebell.com', origin: 'https://rattlebell.com' },
    { text: 'https://Registry.example.com:443/api/?page=1', origin: 'https://registry.example.com' },
    { text: 'http://localhost:3000/', origin: 'http://localhost:3000' },
    { text: 'http://127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
    { text: 'http://[::1]:3000', origin: 'http://[::1]:3000' },
  ])('takes $origin of $text', (example) =>
  {
    expect(findRegistryOrigin(example.text)).toBe(example.origin);
  });

  it.each([
    'http://registry.example.com',
    'http://localhost.example.com',
    'ftp://localhost',
    'file:///rattlebell.json',
    'rattlebell.com',
    '',
  ])('takes none of %j', (text) =>
  {
    expect(findRegistryOrigin(text)).toBeNull();
  });
});
