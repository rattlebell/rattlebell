import type { Disposable } from 'vscode';

import { compilerTargets } from '@rattlebell/contract/compiler-targets';
import { findRegistryOrigin } from '@rattlebell/contract/registry-origin';
import { window, workspace } from 'vscode';

import { settingNames } from '../core/setting-names.ts';

export type ExtensionSettings = {
  // null for an address that is no registry.
  registryOrigin: string | null;
  isLookupEnabled: boolean;
  // Empty where the setting names no program.
  bellPath: string;
  // Empty selects the locked toolchain. A malformed setting must not select a different compiler.
  macCompilerPath: string | null;
  sourceCheckTarget: typeof compilerTargets[number] | null;
};

// VS Code hands on what stands in the file of the settings, whatever type package.json gives it.
export const readExtensionSettings = (): ExtensionSettings =>
{
  const configuration = workspace.getConfiguration();
  const registry = configuration.get<unknown>(settingNames.registry);
  const bellPath = configuration.get<unknown>(settingNames.bellPath);
  const macCompilerPath = configuration.get<unknown>(settingNames.macCompilerPath);
  const sourceCheckTarget = configuration.get<unknown>(settingNames.sourceCheckTarget);

  return {
    registryOrigin: typeof registry === 'string' ? findRegistryOrigin(registry) : null,
    isLookupEnabled: configuration.get<unknown>(settingNames.registryLookups) === true,
    bellPath: typeof bellPath === 'string' ? bellPath.trim() : '',
    macCompilerPath: typeof macCompilerPath === 'string' ? macCompilerPath : null,
    sourceCheckTarget: compilerTargets.find((target) => target === sourceCheckTarget) ?? null,
  };
};

export const REGISTRY_ADDRESS_TEXT =
  `The setting ${settingNames.registry} is no address of a registry. It takes an https address, and plain http only for this machine.`;

// Commands that call bell directly read the program from user settings.
export const readProjectProgram = (settings = readExtensionSettings()): { bellPath: string; registryOrigin: string; } =>
{
  const { bellPath, registryOrigin } = settings;

  if (bellPath === '')
  {
    throw new Error(`The setting ${settingNames.bellPath} names no program.`);
  }

  if (registryOrigin === null)
  {
    throw new Error(REGISTRY_ADDRESS_TEXT);
  }

  return { bellPath: bellPath, registryOrigin: registryOrigin };
};

export const warnAboutRegistryAddress = (settings: ExtensionSettings): void =>
{
  if (settings.registryOrigin === null)
  {
    void window.showWarningMessage(`${REGISTRY_ADDRESS_TEXT} Until then, the extension looks up no package.`);
  }
};

// Not told of the path of bell, which each command reads as it starts.
export const watchRegistrySettings = (onChange: () => void): Disposable =>
{
  return workspace.onDidChangeConfiguration((event) =>
  {
    if ([settingNames.registry, settingNames.registryLookups].some((name) => event.affectsConfiguration(name)))
    {
      onChange();
    }
  });
};
