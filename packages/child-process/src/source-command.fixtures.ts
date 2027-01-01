// Starts Node.js with a TypeScript source of this checkout, whose path or script follows. The lowest Node.js the CLI
// takes, 22.15, runs one with the first flag alone, and warns about it on stderr without the second.
export const specSourceCommand: [string, ...string[]] = [
  process.execPath,
  '--experimental-strip-types',
  '--disable-warning=ExperimentalWarning',
];
