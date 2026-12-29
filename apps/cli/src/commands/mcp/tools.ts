import type { Tool } from './tool.ts';

// What the server tells a client of itself before the first call. A client shows a model its first 4,096 characters.
export const serverInstructions = '';

export const tools: Tool[] = [];
