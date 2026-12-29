import { defineConfig } from 'vitest/config';

import { REAL_TOOLCHAIN_SPECS } from './vitest.config.ts';

export default defineConfig({
  test: {
    name: 'rattlebell-real-toolchain',
    include: [REAL_TOOLCHAIN_SPECS],
    // One after the other, so that each finds the toolchain the first one downloaded.
    fileParallelism: false,
  },
});
