import type { CompilerCommandText } from '../toolchain/host.ts';

import { compilerCommands } from '../toolchain/host.ts';

// Object.keys widens the keys of the table to string; the table holds no key beyond CompilerCommandText.
export const specCommandTexts = Object.keys(compilerCommands) as CompilerCommandText[];

export const SPEC_AVX2_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx avx2 bmi2\n';

// Holds avx, so a search for a part of the name avx2 does not pass for the flag.
export const SPEC_NO_AVX2_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx\n';
