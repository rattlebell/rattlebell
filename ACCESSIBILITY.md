# Accessibility

`bell` is a program for the terminal, so what it prints has to reach everyone who works in one: also without colors, without motion, and through a screen reader.

## What bell does today

- **No meaning in a color alone.** What a color says also stands there as a sign, such as `✓` or `✗`, or as a word. Each part of a bar repeats its sign from the legend, which also gives the count and share. Quiet text uses your terminal's foreground color. `NO_COLOR` takes the colors away and keeps the rest.
- **Motion you can switch off.** `RATTLEBELL_ANIMATION=off` or `TERM=dumb` prints a plain line for each step, in place of the animated line.
- **Plain lines on a terminal.** Run `bell install --plain` or set `RATTLEBELL_PLAIN=1` for short lines without colors, signs, bars or animation. You can still answer questions. Use `--no-plain` to restore the usual terminal display for one call.
- **Data.** `--json` prints each event and the outcome as [JSON](https://rattlebell.com/docs/json-output), for a tool that reads it out in its own way.

[Commands](https://rattlebell.com/docs/commands#output) describes both forms, and [Environment variables](https://rattlebell.com/docs/environment-variables) every switch.

## What we know is missing

- No spec tries a screen reader. If you use one, your report tells us more than any spec.

## Report a barrier

[Open an issue](https://github.com/rattlebell/rattlebell/issues/new/choose) as a bug, and say what you use, such as the screen reader and the terminal. That goes for the website [rattlebell.com](https://rattlebell.com) too, although its source is not in this repository. The label `accessibility` marks these issues.

## When you change what bell prints

- Say everything in the text. A color may only repeat it.
- The helper `drawSpecPerson` in `apps/cli/src/testing/drawn-output.ts` compares the text with colors and the text without, and fails where they differ. It cannot see that two states read the same and differ in their color alone, so look at the text without colors yourself.
