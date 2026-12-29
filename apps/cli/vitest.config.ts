import { configDefaults, defineProject } from 'vitest/config';

// They take the toolchain the public registry serves, 3.3 GB unpacked.
export const REAL_TOOLCHAIN_SPECS = 'src/**/*.end-to-end.spec.ts';

export default defineProject({
  test: {
    name: 'rattlebell',
    // The script test:real-toolchain alone runs these.
    exclude: [...configDefaults.exclude, REAL_TOOLCHAIN_SPECS],
  },
});
