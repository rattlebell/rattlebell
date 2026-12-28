import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PictureTheme, TimedScreen } from './picture.ts';
import type { Timeline } from './timeline.ts';

import { deleteFolderTree } from '../src/lib/file-system.ts';
import { findProcessScreens, processTerminalOutput } from '../src/terminal/process-terminal.ts';
import { buildHeadlessTerminalOutput } from '../src/testing/terminal-output.ts';
import { drawPicture } from './picture.ts';
import { pinProjectCompiler, recordSession, SESSION_COLUMNS } from './session.ts';
import { buildTimeline } from './timeline.ts';

const PICTURE_MAX_BYTES = 64 * 1024;

const repositoryFolder = join(import.meta.dirname, '..', '..', '..');
const assetsFolder = join(repositoryFolder, '.github', 'assets');
const exampleFolder = join(repositoryFolder, 'examples', 'bell_example_shout');

const themes: PictureTheme[] = ['light', 'dark'];

// Nothing else of the person reaches bell, so neither a token nor a variable of CI changes the picture.
const passedVariableNames = ['PATH', 'HOME', 'RATTLEBELL_HOME'];

const buildSessionEnvironment = (): Record<string, string> =>
{
  const passed = passedVariableNames.flatMap((name) =>
  {
    const value = process.env[name];

    return value === undefined ? [] : [[name, value] as const];
  });

  return { ...Object.fromEntries(passed), TERM: 'xterm-256color' };
};

// The session adds the dependency itself.
const removeDependencies = async (projectFolder: string): Promise<void> =>
{
  const manifestPath = join(projectFolder, 'rattlebell.json');
  // JSON.parse returns any; the manifest of the example is an object.
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;

  delete manifest['dependencies'];
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
};

const recordTimeline = async (): Promise<Timeline> =>
{
  const projectFolder = await mkdtemp(join(tmpdir(), 'rattlebell-terminal-picture-'));
  const env = buildSessionEnvironment();

  try
  {
    await cp(exampleFolder, projectFolder, { recursive: true });
    await removeDependencies(projectFolder);
    await pinProjectCompiler({
      projectFolder: projectFolder,
      env: env,
      output: processTerminalOutput,
      screens: findProcessScreens(),
    });

    return buildTimeline(await recordSession({ projectFolder: projectFolder, env: env }));
  }
  finally
  {
    await deleteFolderTree(projectFolder);
  }
};

const replayTimeline = async (timeline: Timeline): Promise<TimedScreen[]> =>
{
  const terminal = buildHeadlessTerminalOutput({ columns: SESSION_COLUMNS, hasColors: true });
  const screens: TimedScreen[] = [];

  for (const write of timeline.writes)
  {
    terminal.output.writeStdout(write.text);
    screens.push({ atMs: write.atMs, rows: await terminal.readScreen() });
  }

  return screens;
};

const timeline = await recordTimeline();
const screens = await replayTimeline(timeline);
const rowCount = Math.max(...screens.map((screen) => screen.rows.length));

const pictures = themes.map((theme) =>
{
  const picture = drawPicture({
    screens: screens,
    durationMs: timeline.durationMs,
    columns: SESSION_COLUMNS,
    rowCount: rowCount,
    theme: theme,
  });
  const sizeBytes = Buffer.byteLength(picture);

  if (sizeBytes > PICTURE_MAX_BYTES)
  {
    throw new Error(`The ${theme} picture takes ${sizeBytes} bytes, more than the ${PICTURE_MAX_BYTES} it may take.`);
  }

  return { path: join(assetsFolder, `terminal-${theme}.svg`), content: picture, sizeBytes: sizeBytes };
});

await mkdir(assetsFolder, { recursive: true });

for (const picture of pictures)
{
  await writeFile(picture.path, picture.content);
  console.log(`${picture.path}: ${picture.sizeBytes} bytes, a loop of ${(timeline.durationMs / 1000).toFixed(1)} s`);
}
