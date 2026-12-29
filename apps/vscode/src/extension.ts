import type { ExtensionContext, TextDocument } from 'vscode';

import { commands, window, workspace } from 'vscode';

import type { ManifestFeatures } from './editor/manifest-features.ts';

import { bellCommandKinds } from './core/bell-command.ts';
import { isManifestDocument } from './editor/manifest-document.ts';

export const activate = (context: ExtensionContext): void =>
{
  let loading: Promise<ManifestFeatures> | null = null;
  let isFailureReported = false;

  const startFeatures = async (): Promise<ManifestFeatures> =>
  {
    // The features bring the schemas of the contract, most of the bundle, which no other JSON file needs.
    const { startManifestFeatures } = await import('./editor/manifest-features.ts');
    const features = startManifestFeatures(context.globalState);

    context.subscriptions.push(features);

    return features;
  };

  // A failed load leaves nothing behind, so the next call tries again.
  const loadFeatures = async (): Promise<ManifestFeatures> =>
  {
    loading ??= startFeatures();

    try
    {
      return await loading;
    }
    catch (error)
    {
      loading = null;
      throw error;
    }
  };

  const loadForDocument = async (document: TextDocument): Promise<void> =>
  {
    if (!isManifestDocument(document))
    {
      return;
    }

    try
    {
      await loadFeatures();
    }
    catch (error)
    {
      if (!isFailureReported)
      {
        isFailureReported = true;
        void window.showErrorMessage(`The extension rattlebell did not start: ${String(error)}`);
      }
    }
  };

  for (const kind of bellCommandKinds)
  {
    context.subscriptions.push(commands.registerCommand(`rattlebell.${kind}`, async () =>
    {
      // VS Code shows the user why a command failed, a failed load among it.
      const features = await loadFeatures();

      await features.runCommand(kind);
    }));
  }

  context.subscriptions.push(workspace.onDidOpenTextDocument((document) => void loadForDocument(document)));
  workspace.textDocuments.forEach((document) => void loadForDocument(document));
};
