// The named colors bell draws with, which follow the theme of the terminal, light or dark; each is a format of styleText
// of node:util.
export const terminalColors = [
  'red',
  'green',
  'yellow',
  'magenta',
  'gray',
  'redBright',
  'greenBright',
  'yellowBright',
  'magentaBright',
  'cyanBright',
  'whiteBright',
] as const;

export type TerminalColor = (typeof terminalColors)[number];
