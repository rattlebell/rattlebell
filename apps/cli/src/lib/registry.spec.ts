import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { describe, expect, it } from 'vitest';

import { findRegistryOption } from './registry.ts';

const OTHER_REGISTRY_URL = 'https://registry.example.com';

describe('findRegistryOption', () =>
{
  it.each([
    { title: 'the default registry', registryUrl: DEFAULT_REGISTRY_URL, env: {}, isNamed: false },
    { title: 'another registry', registryUrl: OTHER_REGISTRY_URL, env: {}, isNamed: true },
    {
      title: 'the default registry where the environment names another one',
      registryUrl: DEFAULT_REGISTRY_URL,
      env: { RATTLEBELL_REGISTRY: OTHER_REGISTRY_URL },
      isNamed: true,
    },
  ])('answers whether a further call names $title: $isNamed', ({ registryUrl, env, isNamed }) =>
  {
    expect(findRegistryOption({ registryUrl: registryUrl, env: env })).toBe(isNamed ? registryUrl : null);
  });
});
