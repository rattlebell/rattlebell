import type { BellResult } from '@rattlebell/contract/errors';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { findRegistryOrigin } from '@rattlebell/contract/registry-origin';

// The origin of the registry, the one spelling under which credentials store its token.
export const parseRegistryUrl = (text: string): BellResult<string> =>
{
  const origin = findRegistryOrigin(text);

  if (origin === null)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The registry URL "${text}" is not an https URL.`,
        fix:
          `Pass the origin of the registry, such as --registry ${DEFAULT_REGISTRY_URL}, or set RATTLEBELL_REGISTRY to it. Plain http is taken only for localhost.`,
      },
    };
  }

  return { success: true, value: origin };
};
