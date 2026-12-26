import ansiRegex from 'ansi-regex';

// Every control character but the line break and the tab.
const CONTROL_CHARACTER_EXPRESSION = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu;

// A text from outside bell, such as a line of the compiler, an error of the registry, or the description of a package,
// may hold escape sequences that move the cursor or rewrite the screen, so the terminal gets its characters alone.
// ansi-regex and not stripVTControlCharacters of node:util, whose pattern differs between the versions of Node.js.
export const stripTerminalControls = (text: string): string =>
{
  return text.replace(ansiRegex(), '').replace(CONTROL_CHARACTER_EXPRESSION, '');
};
