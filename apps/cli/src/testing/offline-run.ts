import type { OfflineRun } from '../lib/offline.ts';

// For a context whose registry a spec answers itself, so only what a command makes of a run offline counts.
export const specOfflineRun: OfflineRun = { getOldestLoadTime: () => null };
