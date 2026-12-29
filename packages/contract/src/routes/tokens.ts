import { z } from 'zod';

import { CI_TOKEN_MAX_LIFETIME_DAYS } from '../limits.ts';

import type { RouteGroup } from './entry.ts';

import { accountTokenKinds } from './entry.ts';

export const tokenViewSchema = z.object({
  id: z.string(),
  kind: z.enum(accountTokenKinds),
  // The name the account gave a ci token; null for the other kinds.
  label: z.string().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});

export type TokenView = z.infer<typeof tokenViewSchema>;

const userCodeSchema = z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u);

// The answer of every exchange of a proof for a token; the secret is shown this once and stored nowhere.
export const issuedTokenSchema = z.object({ secret: z.string(), expiresAt: z.iso.datetime() });

export const tokensRoutes = {
  listTokens: {
    kind: 'json',
    method: 'GET',
    path: '/tokens',
    accepts: ['session'],
    request: z.object({}),
    response: z.object({ tokens: z.array(tokenViewSchema) }),
  },
  createCiToken: {
    kind: 'json',
    method: 'POST',
    path: '/tokens',
    accepts: ['session'],
    request: z.object({
      label: z.string().min(1).max(64),
      lifetimeDays: z.number().int().min(1).max(CI_TOKEN_MAX_LIFETIME_DAYS),
    }),
    // The secret is shown this once and stored nowhere.
    response: z.object({ token: tokenViewSchema, secret: z.string() }),
  },
  revokeToken: {
    kind: 'json',
    method: 'DELETE',
    path: '/tokens/:id',
    accepts: ['session'],
    request: z.object({ id: z.string().min(1) }),
    response: z.object({ revoked: z.literal(true) }),
  },
  // Revokes the token the request carries, as `bell logout` ends its token at the registry.
  revokeCurrentToken: {
    kind: 'json',
    method: 'POST',
    path: '/tokens/current/revoke',
    accepts: ['session', 'cli', 'ci'],
    request: z.object({}),
    response: z.object({ revoked: z.literal(true) }),
  },
  // The login of the CLI: the CLI starts a request, the account approves its user code on the website, the CLI polls.
  startDeviceLogin: {
    kind: 'json',
    method: 'POST',
    path: '/device',
    accepts: [],
    request: z.object({}),
    response: z.object({
      deviceCode: z.string(),
      userCode: userCodeSchema,
      verificationUrl: z.url(),
      expiresInSeconds: z.number().int().positive(),
      pollIntervalSeconds: z.number().int().positive(),
    }),
  },
  getDeviceLogin: {
    kind: 'json',
    method: 'GET',
    path: '/device/:userCode',
    accepts: ['session'],
    request: z.object({ userCode: userCodeSchema }),
    response: z.object({ userCode: userCodeSchema, createdAt: z.iso.datetime(), approved: z.boolean() }),
  },
  approveDeviceLogin: {
    kind: 'json',
    method: 'POST',
    path: '/device/:userCode/approve',
    accepts: ['session'],
    request: z.object({ userCode: userCodeSchema }),
    response: z.object({ approved: z.literal(true) }),
  },
  // Answers device-code-pending until the account approved, then the token of kind cli, once.
  pollDeviceLogin: {
    kind: 'json',
    method: 'POST',
    path: '/device/token',
    accepts: [],
    request: z.object({ deviceCode: z.string().min(1) }),
    response: issuedTokenSchema,
  },
} satisfies RouteGroup;
