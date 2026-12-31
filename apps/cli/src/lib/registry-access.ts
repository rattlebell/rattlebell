import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { ReadingClient } from '../private-packages/reading-client.ts';
import type { RecordFault, RegistryRecords, SavedAnswers } from './registry-records.ts';

import { buildNetworkRequiredError, buildNotStoredError, formatDocumentText, TOOLCHAIN_LIST_TEXT } from './offline.ts';
import { createRegistryRecords, findRegistryAnswer } from './registry-records.ts';

export type RegistryAccess = Pick<CommandContext, 'registry' | 'fetch' | 'offline' | 'findRecordFault'>;

type RegistryAccessParams = Pick<CommandContext, 'registryUrl' | 'registryReading' | 'fetch' | 'now' | 'report'> & {
  storeFolderPath: string;
};

// The answer a run gives for each of the two calls whose answers the store saves.
type AnswerRecordedCall = <T>(params: {
  savedAnswers: SavedAnswers<T>;
  // What an error calls the answer.
  text: string;
  loadFromRegistry: () => Promise<BellResult<T>>;
  // Asked once the registry answered, which says of a package where it lives.
  canBePrivate: () => boolean;
}) => Promise<BellResult<T>>;

// The client with its two calls whose answers the store saves led through answerRecordedCall.
const buildStoreRoutedClient = (params: {
  client: ReadingClient;
  records: RegistryRecords;
  registryReading: CommandContext['registryReading'];
  answerRecordedCall: AnswerRecordedCall;
}): ReadingClient =>
{
  return {
    ...params.client,
    packages: {
      ...params.client.packages,
      getPackageDocument: (request) =>
      {
        const name = packageNameSchema.parse(request.name);

        return params.answerRecordedCall({
          savedAnswers: params.records.getPackageDocumentAnswers(name),
          text: formatDocumentText(name),
          loadFromRegistry: () => params.client.packages.getPackageDocument(request),
          canBePrivate: () => params.registryReading.canBePrivate(name),
        });
      },
    },
    toolchains: {
      ...params.client.toolchains,
      getToolchainList: (request) =>
      {
        return params.answerRecordedCall({
          savedAnswers: params.records.toolchainListAnswers,
          text: TOOLCHAIN_LIST_TEXT,
          loadFromRegistry: () => params.client.toolchains.getToolchainList(request),
          canBePrivate: () => false,
        });
      },
    },
  };
};

// Never answers from the store, also where the registry gives no answer: whoever blocks the network could else hide a
// yank or a refusal.
const openRecordingAccess = (params: RegistryAccessParams, records: RegistryRecords): RegistryAccess =>
{
  const faults: RecordFault[] = [];

  const noteFault = (fault: RecordFault): void =>
  {
    if (fault.isOlderRecordLeft && !faults.some((noted) => noted.isOlderRecordLeft))
    {
      params.report({
        kind: 'notice',
        text:
          `A later run with --offline would take an older answer than the one the registry gives now. ${fault.error.message}`,
      });
    }

    faults.push(fault);
  };

  return {
    registry: buildStoreRoutedClient({
      client: params.registryReading.openClient(params.fetch),
      records: records,
      registryReading: params.registryReading,
      answerRecordedCall: async (call) =>
      {
        const loadedAt = params.now();
        const result = await call.loadFromRegistry();
        const answer = findRegistryAnswer(result);

        if (answer !== null)
        {
          const fault = await call.savedAnswers.save({
            loadedAt: loadedAt,
            answer: answer,
            canBePrivate: call.canBePrivate(),
            now: params.now,
          });

          if (fault !== null)
          {
            noteFault(fault);
          }
        }

        return result;
      },
    }),
    fetch: params.fetch,
    offline: null,
    findRecordFault: (): BellError | null => faults[0]?.error ?? null,
  };
};

// In the form of a refusal of the registry. Every call of the client reads it except fetchTarball and
// fetchToolchainArchive, which openStoredAccess replaces.
const refuseRequest: typeof fetch = () =>
{
  return Promise.resolve(Response.json(buildNetworkRequiredError(), { status: 503 }));
};

const refuseDownload = (): Promise<BellResult<Response>> =>
{
  return Promise.resolve({ success: false, error: buildNetworkRequiredError() });
};

const openStoredAccess = (params: RegistryAccessParams, records: RegistryRecords): RegistryAccess =>
{
  const loadTimes: number[] = [];
  const client: ReadingClient = {
    ...params.registryReading.openClient(refuseRequest),
    // These two read no refusal and take any status for a file the registry does not hold.
    fetchTarball: refuseDownload,
    fetchToolchainArchive: refuseDownload,
  };

  return {
    registry: buildStoreRoutedClient({
      client: client,
      records: records,
      registryReading: params.registryReading,
      answerRecordedCall: async (call) =>
      {
        const saved = await call.savedAnswers.load();

        if (!saved.success)
        {
          return saved;
        }

        if (saved.value === null)
        {
          return { success: false, error: buildNotStoredError([call.text]) };
        }

        loadTimes.push(saved.value.loadedAt.getTime());

        return saved.value.answer;
      },
    }),
    fetch: refuseRequest,
    offline: { getOldestLoadTime: () => loadTimes.length === 0 ? null : new Date(Math.min(...loadTimes)) },
    findRecordFault: () => null,
  };
};

export const openRegistryAccess = (params: RegistryAccessParams & { isOffline: boolean; }): RegistryAccess =>
{
  const records = createRegistryRecords({ storeFolderPath: params.storeFolderPath, registryUrl: params.registryUrl });

  return params.isOffline ? openStoredAccess(params, records) : openRecordingAccess(params, records);
};
