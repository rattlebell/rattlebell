import type { CompilerIdentity } from './compilers.ts';

import { compilerIdentitySchema, compilerPinSchema } from './compilers.ts';

export const SPEC_FOUNDATION_VERSION = '0.1.0-preview.3';
export const SPEC_FOUNDATION_COMMIT = '5e4eded2ac5599c3f13a62d70219694c4853e85e';
export const SPEC_ANTHROPIC_COMMIT = '0123456789abcdef0123456789abcdef01234567';
export const SPEC_PIN = compilerPinSchema.parse(`rattle-foundation@${SPEC_FOUNDATION_VERSION}`);

export const buildSpecFoundationCompiler = (
  version = SPEC_FOUNDATION_VERSION,
  commit = SPEC_FOUNDATION_COMMIT,
): CompilerIdentity =>
{
  return compilerIdentitySchema.parse({
    distribution: 'rattle-foundation',
    version: version,
    commit: commit,
    target: 'x86_64-linux',
  });
};

export const buildSpecAnthropicCompiler = (commit = SPEC_ANTHROPIC_COMMIT): CompilerIdentity =>
{
  return compilerIdentitySchema.parse({
    distribution: 'anthropic',
    version: null,
    commit: commit,
    target: 'x86_64-linux',
  });
};
