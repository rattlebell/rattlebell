import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageVisibility } from '@rattlebell/contract/routes/publish';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, getPackageScope } from '@rattlebell/contract/names';
import { packageVisibilitySchema } from '@rattlebell/contract/routes/publish';

import type { CommandContext, PersonQuestion } from '../command.ts';

import { refuseArguments } from '../command.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { askForAnswer } from './unconfirmed-step.ts';

// null where the call names neither.
export const parseVisibilityOptions = (params: {
  options: { private: boolean; public: boolean; };
  name: PackageName;
}): BellResult<PackageVisibility | null> =>
{
  if (params.options.private && params.options.public)
  {
    return refuseArguments('publish', 'bell publish takes --private or --public, not both.');
  }

  if (params.options.private && getPackageScope(params.name) === null)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message:
          `bell publish --private needs a package name with a scope, whose readers may read the package, but ${params.name} has none.`,
        fix:
          `Give the package a name with a scope of yours in ${MANIFEST_FILE_NAME}, such as acme__billing, then run \`bell publish --private\` again. Run \`bell publish --public\` instead only where everybody may read the package.`,
      },
    };
  }

  if (params.options.private)
  {
    return { success: true, value: 'private' };
  }

  return { success: true, value: params.options.public ? 'public' : null };
};

// The visibility the version gets by the answer to startPublish, whose null stands for everybody.
export const getPublishedVisibility = (answered: PackageVisibility | null): PackageVisibility =>
{
  return answered ?? 'public';
};

const visibilityReaders: Record<PackageVisibility, string> = {
  private: 'the readers of its scope alone',
  public: 'everybody',
};

// By the visibility the registry would give. An agent follows a fix as it stands, so none sends it to publish for
// everybody what the call asks to keep private.
const visibilityRefusalFixes: Record<PackageVisibility, string> = {
  private:
    'Run `bell publish --private` to publish the version for the readers of the scope, or have an owner of the scope make the package public on the website of the registry, then run `bell publish --public` again.',
  public:
    'Name a registry that takes private packages with --registry, then run `bell publish --private` again. Run `bell publish --public` instead only where everybody may read the package.',
};

// null where the registry publishes the version as the call asks, or the call asks for nothing.
export const findVisibilityRefusal = (params: {
  asked: PackageVisibility | null;
  answered: PackageVisibility | null;
}): BellError | null =>
{
  const published = getPublishedVisibility(params.answered);

  if (params.asked === null || params.asked === published)
  {
    return null;
  }

  return {
    code: 'not-implemented',
    message: `The call asks for a ${params.asked} package, but the registry would publish it for ${
      visibilityReaders[published]
    }. Nothing was uploaded.`,
    fix: visibilityRefusalFixes[published],
  };
};

const parseVisibilityAnswer = (answer: string): PackageVisibility | null =>
{
  const parsed = packageVisibilitySchema.safeParse(answer.trim().toLowerCase());

  return parsed.success ? parsed.data : null;
};

// Whether the run reads the private packages of the scope of the name. A name without a scope sends no request.
export const isScopeReadable = async (
  client: Pick<RegistryClient, 'members'>,
  name: PackageName,
): Promise<BellResult<boolean>> =>
{
  const scope = getPackageScope(name);

  if (scope === null)
  {
    return { success: true, value: false };
  }

  const listed = await client.members.listMemberScopes({});

  return listed.success
    ? { success: true, value: listed.value.scopes.some((entry) => entry.scope === scope) }
    : listed;
};

const buildVisibilityQuestion = (name: PackageName): PersonQuestion =>
{
  return {
    blocks: [
      buildStatus({
        state: 'question',
        title: `${formatPackageDisplayName(name)} is new in the registry`,
        body: [
          buildNote(
            'private: only the readers of its scope can find and install it. It can become public later.',
            'public: everybody can find and install it. It can never become private.',
          ),
        ],
      }),
    ],
    question: 'Publish it private or public? [private/public]',
  };
};

// Asks a person for the visibility of a new package in a scope whose private packages the run reads. null where the
// question cannot matter, or the registry does not say whether it does: then the registry decides.
export const askForVisibility = async (params: {
  context: Pick<CommandContext, 'askPerson' | 'fetch' | 'registryReading'>;
  name: PackageName;
}): Promise<BellResult<PackageVisibility | null>> =>
{
  // Not context.registry, which would save the missing document for a later run offline.
  const client = params.context.registryReading.openClient(params.context.fetch);
  const readable = await isScopeReadable(client, params.name);

  if (!readable.success || !readable.value)
  {
    return { success: true, value: null };
  }

  const document = await client.packages.getPackageDocument({ name: params.name });

  if (document.success || document.error.code !== 'not-found')
  {
    return { success: true, value: null };
  }

  return await askForAnswer({
    askPerson: params.context.askPerson,
    question: buildVisibilityQuestion(params.name),
    parseAnswer: parseVisibilityAnswer,
    expectedAnswer: 'private or public',
    step: `whether the new package ${formatPackageDisplayName(params.name)} is private or public`,
    confirmation:
      `Run the command again with --private to publish it for ${visibilityReaders.private}, or with --public to publish it for ${visibilityReaders.public}.`,
  });
};
