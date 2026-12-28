import type { Disposable } from 'vscode';

import { findRegistryOrigin } from '@rattlebell/contract/registry-origin';
import { window, workspace } from 'vscode';

export type ExtensionSettings = {
  // null for an address that is no registry.
  registryOrigin: string | null;
  isLookupEnabled: boolean;
  // Empty where the setting names no program.
  bellPath: string;
};

// VS Code hands on what stands in the file of the settings, whatever type package.json gives it.
export const readExtensionSettings = (): ExtensionSettings =>
{
  const configuration = workspace.getConfiguration('rattlebell');
  const registry = configuration.get<unknown>('registry');
  const bellPath = configuration.get<unknown>('bellPath');

  return {
    registryOrigin: typeof registry === 'string' ? findRegistryOrigin(registry) : null,
    isLookupEnabled: configuration.get<unknown>('registryLookups') === true,
    bellPath: typeof bellPath === 'string' ? bellPath.trim() : '',
  };
};

export const REGISTRY_ADDRESS_TEXT =
  'The setting rattlebell.registry is no address of a registry. It takes an https address, and plain http only for this machine.';

export const warnAboutRegistryAddress = (settings: ExtensionSettings): void =>
{
  if (settings.registryOrigin === null)
  {
    void window.showWarningMessage(`${REGISTRY_ADDRESS_TEXT} Until then, the extension looks up no package.`);
  }
};

// Not told of rattlebell.bellPath, which each command reads as it starts.
export const watchRegistrySettings = (onChange: () => void): Disposable =>
{
  return workspace.onDidChangeConfiguration((event) =>
  {
    if (event.affectsConfiguration('rattlebell.registry') || event.affectsConfiguration('rattlebell.registryLookups'))
    {
      onChange();
    }
  });
};
