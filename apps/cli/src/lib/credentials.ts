import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { CredentialsFile } from '@rattlebell/contract/credentials';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { credentialsFileSchema } from '@rattlebell/contract/credentials';

import { attemptFileSystemCall } from './file-system.ts';
import { loadJsonFile, saveJsonFile } from './json-file.ts';

// The tokens of the user by registry URL, in one file only the user can read.
export type CredentialsStore = {
  // null when no token is stored for the registry.
  loadToken: (registryUrl: string) => Promise<BellResult<string | null>>;
  saveToken: (params: { registryUrl: string; token: string; }) => Promise<BellResult<null>>;
  deleteToken: (registryUrl: string) => Promise<BellResult<null>>;
};

export const CREDENTIALS_FILE_NAME = 'credentials.json';

const buildInvalidCredentialsError = (filePath: string, fault: string): BellError =>
{
  return {
    code: 'invalid-credentials',
    message: `The credentials file ${filePath} ${fault}.`,
    fix:
      `Repair ${filePath} so it holds JSON of the form {"registries": {"<registry origin>": {"token": "<token>"}}}, or delete it, check that the current user can read it, then run \`bell login\` again.`,
  };
};

const loadCredentialsFile = async (filePath: string): Promise<BellResult<CredentialsFile>> =>
{
  const outcome = await loadJsonFile({ filePath: filePath, schema: credentialsFileSchema });

  switch (outcome.kind)
  {
    case 'absent':
      return { success: true, value: { registries: {} } };
    case 'parsed':
      return { success: true, value: outcome.value };
    case 'unreadable':
      return {
        success: false,
        error: buildInvalidCredentialsError(filePath, `cannot be read: ${outcome.systemCode}`),
      };
    case 'not-json':
      // The syntax error of V8 quotes the input, which holds tokens, so it never reaches the error.
      return {
        success: false,
        error: buildInvalidCredentialsError(filePath, 'is not JSON'),
      };
    case 'invalid':
      return {
        success: false,
        error: buildInvalidCredentialsError(filePath, `does not match the credentials format: ${outcome.issueList}`),
      };
  }
};

const saveCredentialsFile = async (params: {
  filePath: string;
  file: CredentialsFile;
}): Promise<BellResult<null>> =>
{
  const folderPath = dirname(params.filePath);
  const created = await attemptFileSystemCall({
    action: 'create the folder',
    path: folderPath,
    call: () =>
    {
      return mkdir(folderPath, { recursive: true, mode: 0o700 });
    },
  });

  if (!created.success)
  {
    return created;
  }

  return saveJsonFile({ filePath: params.filePath, value: params.file, fileMode: 0o600 });
};

export const createCredentialsStore = (filePath: string): CredentialsStore =>
{
  return {
    loadToken: async (registryUrl) =>
    {
      const loaded = await loadCredentialsFile(filePath);

      if (!loaded.success)
      {
        return loaded;
      }

      const registries = loaded.value.registries;
      const token = Object.hasOwn(registries, registryUrl) ? registries[registryUrl]?.token ?? null : null;

      return { success: true, value: token };
    },
    saveToken: async (params) =>
    {
      const loaded = await loadCredentialsFile(filePath);

      if (!loaded.success)
      {
        return loaded;
      }

      const file = {
        ...loaded.value,
        registries: { ...loaded.value.registries, [params.registryUrl]: { token: params.token } },
      };

      return saveCredentialsFile({ filePath: filePath, file: file });
    },
    deleteToken: async (registryUrl) =>
    {
      const loaded = await loadCredentialsFile(filePath);

      if (!loaded.success)
      {
        return loaded;
      }

      if (!Object.hasOwn(loaded.value.registries, registryUrl))
      {
        return { success: true, value: null };
      }

      const registries = Object.fromEntries(
        Object.entries(loaded.value.registries).filter(([url]) =>
        {
          return url !== registryUrl;
        }),
      );

      return saveCredentialsFile({ filePath: filePath, file: { ...loaded.value, registries: registries } });
    },
  };
};
