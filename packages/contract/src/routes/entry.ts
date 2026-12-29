import type { z } from 'zod';

export const API_BASE_PATH = '/api/v1';

// The kinds of token an account holds, which a listing of its tokens shows.
export const accountTokenKinds = ['session', 'cli', 'ci'] as const;

export type AccountTokenKind = (typeof accountTokenKinds)[number];

// The kind of a token is its right: a route names the kinds it takes. A token of kind oidc acts for a trusted
// publisher of one package, not for an account. One of kind read reads the private packages of one scope and does nothing
// else; it belongs to the scope, so no listing of the tokens of an account shows it.
export const tokenKinds = [...accountTokenKinds, 'oidc', 'read'] as const;

export type TokenKind = (typeof tokenKinds)[number];

export type JsonRouteEntry = {
  kind: 'json';
  method: 'GET' | 'POST' | 'DELETE';
  // Below API_BASE_PATH, with one `:field` segment per path parameter, each a field of the request.
  path: string;
  // Empty for a public route. A public GET answers with an ETag and `no-cache`, so the edge asks again at every
  // read, unless it names maxAgeSeconds; every other route answers `no-store`.
  accepts: TokenKind[];
  // On a public GET alone: for how long the edge and the client may show an answer again without asking.
  maxAgeSeconds?: number;
  // One flat object: the path parameters by name, the other fields from the query of a GET or a DELETE and from the
  // JSON body of a POST.
  request: z.ZodType;
  response: z.ZodType;
};

// A route the browser navigates to, by a link or a form, and that answers with a redirect, such as the start of the
// GitHub login. Its request is one flat object too: the path parameters, the query of a GET, the form fields of a POST.
export type NavigationRouteEntry = {
  kind: 'navigation';
  method: 'GET' | 'POST';
  path: string;
  accepts: TokenKind[];
  request: z.ZodType;
};

export type RouteEntry = JsonRouteEntry | NavigationRouteEntry;

// A route group is one object of entries, written `{ … } satisfies RouteGroup`, which keeps the type of each schema.
export type RouteGroup = Record<string, RouteEntry>;
