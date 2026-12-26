import type { CompilerCommandText } from '../toolchain/host.ts';

export const specCommandTexts: CompilerCommandText[] = ['bell build', 'bell check', 'bell prove'];

export const SPEC_AVX2_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx avx2 bmi2\n';

// Holds avx, so a search for a part of the name avx2 does not pass for the flag.
export const SPEC_NO_AVX2_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx\n';
