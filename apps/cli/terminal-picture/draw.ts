import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TimedScreen } from './picture.ts';
import type { Timeline } from './timeline.ts';

import { deleteFolderTree } from '../src/lib/file-system.ts';
import { readProcessEnvironment } from '../src/lib/process-environment.ts';
import { findProcessScreens, processTerminalOutput } from '../src/terminal/process-terminal.ts';
import { buildHeadlessTerminalOutput } from '../src/testing/terminal-output.ts';
import { buildSessionEnvironment } from './environment.ts';
import { drawPicture, pictureThemes } from './picture.ts';
import { createSessionProject } from './project.ts';
import { installProjectToolchain, recordSession, SESSION_COLUMNS, SESSION_TITLE } from './session.ts';
import { buildTimeline } from './timeline.ts';

const PICTURE_MAX_BYTES = 64 * 1024;

const repositoryFolder = join(import.meta.dirname, '..', '..', '..');
const assetsFolder = join(repositoryFolder, '.github', 'assets');
const exampleFolder = join(repositoryFolder, 'examples', 'bell_example_shout');

const recordTimeline = async (): Promise<Timeline> =>
{
  const projectFolder = await mkdtemp(join(tmpdir(), 'rattlebell-terminal-picture-'));
  const env = buildSessionEnvironment(readProcessEnvironment());

  try
  {
    await createSessionProject(exampleFolder, projectFolder);
    await installProjectToolchain({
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

const pictures = pictureThemes.map((theme) =>
{
  const picture = drawPicture({
    screens: screens,
    durationMs: timeline.durationMs,
    columns: SESSION_COLUMNS,
    theme: theme,
    title: SESSION_TITLE,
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
