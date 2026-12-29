import type { StoreInstallResult } from '../toolchain/project-toolchain.ts';
import type { StatusRow } from './blocks.ts';

import { formatToolchainText } from '../resolve/toolchain-lock.ts';
import { buildStatusRow } from './blocks.ts';

const formatInstallState = (installed: boolean): string =>
{
  return installed ? 'downloaded' : 'in the store already';
};

// The toolchain, and its proof kit where the command asked for one.
export const listToolchainRows = (result: StoreInstallResult): StatusRow[] =>
{
  const toolchainRow = buildStatusRow({
    state: 'done',
    title: formatToolchainText(result.toolchain.compiler),
    detail: formatInstallState(result.installed),
  });

  return result.proofKit === null
    ? [toolchainRow]
    : [
      toolchainRow,
      buildStatusRow({ state: 'done', title: 'Proof kit', detail: formatInstallState(result.proofKit.installed) }),
    ];
};
