import type { DocumentFilter, Memento } from 'vscode';

import { createDeadlineFetch } from '@rattlebell/contract/deadline-fetch';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';
import { CodeActionKind, Disposable, languages, window } from 'vscode';

import type { BellCommand } from '../core/bell-arguments.ts';

import { createRegistryLookups } from '../registry/package-lookup.ts';
import { runBellCommand } from './commands.ts';
import { createCompletionProvider } from './completion.ts';
import { createHoverProvider } from './hover.ts';
import { startMarks } from './marks.ts';
import { createQuickFixProvider } from './quick-fix.ts';
import { startRattleRecommendation } from './rattle-recommendation.ts';
import { readExtensionSettings, warnAboutRegistryAddress, watchRegistrySettings } from './settings.ts';

const REGISTRY_DEADLINE_MS = 10_000;

const manifestSelector: DocumentFilter = { scheme: 'file', pattern: `**/${MANIFEST_FILE_NAME}` };

export type ManifestFeatures = {
  runCommand: (kind: BellCommand['kind']) => Promise<void>;
  dispose: () => void;
};

// Everything that asks the registry, on lookups of its own.
const startRegistryFeatures = (writeLogLine: (line: string) => void): Disposable =>
{
  const settings = readExtensionSettings();
  const lookups = createRegistryLookups({
    registryOrigin: settings.registryOrigin,
    isLookupEnabled: settings.isLookupEnabled,
    fetch: createDeadlineFetch(REGISTRY_DEADLINE_MS),
    readClock: () => new Date(),
    writeLogLine: writeLogLine,
  });

  warnAboutRegistryAddress(settings);

  return Disposable.from(
    startMarks(lookups),
    languages.registerHoverProvider(manifestSelector, createHoverProvider(lookups, settings.registryOrigin)),
    languages.registerCompletionItemProvider(manifestSelector, createCompletionProvider(lookups), '"'),
    languages.registerCodeActionsProvider(manifestSelector, createQuickFixProvider(lookups), {
      providedCodeActionKinds: [CodeActionKind.QuickFix],
    }),
  );
};

export const startManifestFeatures = (globalState: Memento): ManifestFeatures =>
{
  const log = window.createOutputChannel('rattlebell');
  const writeLogLine = (line: string): void =>
  {
    log.appendLine(line);
  };
  let registryFeatures = startRegistryFeatures(writeLogLine);
  const settingsWatch = watchRegistrySettings(() =>
  {
    // Started anew whole, so no answer of the registry before stays.
    registryFeatures.dispose();
    registryFeatures = startRegistryFeatures(writeLogLine);
  });
  const recommendation = startRattleRecommendation(globalState);

  return {
    runCommand: runBellCommand,
    dispose: () =>
    {
      settingsWatch.dispose();
      recommendation.dispose();
      registryFeatures.dispose();
      log.dispose();
    },
  };
};
