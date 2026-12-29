import { describe, expect, it } from 'vitest';

import { buildSampleToolchain } from './sample-runs.fixtures.ts';
import { getToolPlaces } from './tool-places.ts';

describe('getToolPlaces', () =>
{
  it.each([
    {
      title: 'its folders of this machine where the tool runs on it',
      folders: null,
      toolchainFolderPath: '/toolchain',
      workFolderPath: '/work',
    },
    {
      title: 'the folders a container shows, whatever the ones of this machine are called',
      folders: { toolchainFolderPath: '/in/toolchain', workFolderPath: '/in/work' },
      toolchainFolderPath: '/in/toolchain',
      workFolderPath: '/in/work',
    },
  ])('answers $title', (testCase) =>
  {
    const run = { toolchain: buildSampleToolchain('/toolchain'), workFolderPath: '/work' };

    expect(getToolPlaces(testCase, run)).toEqual({
      toolchainFolderPath: testCase.toolchainFolderPath,
      folders: {
        workFolderPath: testCase.workFolderPath,
        projectFolderPath: `${testCase.workFolderPath}/project`,
        targetFolderPath: `${testCase.workFolderPath}/target`,
        homeFolderPath: `${testCase.workFolderPath}/home`,
        temporaryFolderPath: `${testCase.workFolderPath}/temporary`,
      },
    });
  });
});
