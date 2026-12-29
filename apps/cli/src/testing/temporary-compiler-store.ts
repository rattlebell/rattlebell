import { onTestFinished } from 'vitest';

import type { CompilerStore } from '../lib/compiler-store.ts';

import { createCompilerStore } from '../lib/compiler-store.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

// Specs that call a command directly have no process entry to give its claims back. These stand beside
// the temporary store, so taking the store away alone would leave them behind.
export const createTemporaryCompilerStore = async (): Promise<CompilerStore> =>
{
  const store = createCompilerStore(await createTemporaryFolder());

  onTestFinished(store.release);

  return store;
};
