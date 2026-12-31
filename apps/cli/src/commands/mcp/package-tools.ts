import { z } from 'zod';

import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import type { DependencyChainLink } from '../../lib/dependency-chains.ts';
import type { CapabilitiesResult } from '../../resolve/capabilities/capability-list.ts';
import type { CapabilityReview } from '../../resolve/capabilities/capability-review.ts';
import type { AddResult } from '../add.ts';
import type { AuditResult } from '../audit.ts';
import type { InstallResult } from '../install.ts';
import type { WhyResult } from '../why.ts';

import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';

import { parseArgumentPackageName } from '../../lib/package-arguments.ts';
import { addCommand } from '../add.ts';
import { auditCommand } from '../audit.ts';
import { capabilitiesCommand } from '../capabilities.ts';
import { WHY_LIMIT_MAX, whyCommand } from '../why.ts';
import { ENTRIES_MAX_COUNT } from './answer.ts';
import { loadNamedPackage } from './named-package.ts';
import { defineTool } from './tool.ts';

type WhyAnswer = Omit<WhyResult, 'chains'> & {
  chains: { links: DependencyChainLink[]; }[];
};

type AuditAnswer = Pick<
  AuditResult,
  'projectName' | 'findings' | 'unchecked' | 'unservedAdvisories' | 'youngFixes'
>;

// Flat, so that the words of a publisher in the report of the install stand apart from what the call changed, and a
// field too large for the answer takes no other one with it.
type AddAnswer =
  & Pick<AddResult, 'added' | 'addedReleaseAgeExclusions'>
  & Omit<InstallResult, 'packages'>
  & {
    // Of the package the call names.
    locked: LockedPackage | null;
    gainedCapabilities: CapabilityReview['gained'];
    unreadCapabilities: CapabilityReview['unread'];
  };

export const whyPackageTool = defineTool({
  name: 'why_package',
  title: 'Say why a package is there',
  description:
    'List each chain of dependencies that brings a package of the lockfile into the project. Use it before you replace a package or change its range. It answers at once and starts no compiler.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: {
    package: z.string().describe('A package of the lockfile, such as @acme/http, without a version.'),
    shortest: z.boolean().optional().describe('Return only the first shortest chain, as bell audit does.'),
    limit: z.int().min(1).max(WHY_LIMIT_MAX).optional().describe(
      'Stop after this many chains before pagination. hasMore says whether another chain exists. Leave out shortest.',
    ),
  },
  takesTurn: false,
  plan: {
    trustedKeys: ['projectName', 'name', 'locked', 'list', 'isUnsafe', 'shortestOnly', 'limit', 'hasMore'],
    list: {
      key: 'chains',
      trustedKeys: ['links'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'The shortest chains come first.',
    },
    wholeHint: 'Run `bell why --json` in the project, with the name of the package, for the whole of it.',
  },
  run: async (input, context) =>
  {
    const explained = await whyCommand.run({
      options: { shortest: input.shortest ?? false, limit: input.limit?.toString() ?? null },
      positionals: [input.package],
    }, context);

    if (!explained.success)
    {
      return explained;
    }

    const answer: WhyAnswer = {
      ...explained.value,
      chains: explained.value.chains.map((chain) => ({ links: chain })),
    };

    return { success: true, value: answer };
  },
});

// The one package, and of those without an answer the ones that its own answer lacks or rests on.
const selectCapabilities = (result: CapabilitiesResult, name: PackageName): CapabilitiesResult =>
{
  const packages = result.packages.filter((listed) => listed.name === name);
  const answeringNames = new Set([
    name,
    ...packages.flatMap((listed) => listed.throughDependencies).flatMap((inherited) =>
    {
      return inherited.state === 'absent' ? [] : inherited.packages;
    }),
  ]);

  return {
    projectName: result.projectName,
    packages: packages,
    unread: result.unread.filter((unread) => answeringNames.has(unread.name)),
    unchecked: result.unchecked.filter((unchecked) => answeringNames.has(unchecked.name)),
  };
};

export const getCapabilitiesTool = defineTool({
  name: 'get_capabilities',
  title: 'Read what packages may do',
  description:
    'Say what the project and each locked package may do to the machine: any IO, IO under a contract, and foreign code, with the functions it comes from. Use it before you trust a package. It runs the compiler on the source of the packages, inside the isolation of `bell check`, which can take a minute.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    package: z.string().optional().describe(
      'Answer this package of the lockfile alone, such as @acme/http, or the project by its own name. Leave it out for all.',
    ),
  },
  takesTurn: true,
  plan: {
    trustedKeys: ['projectName'],
    list: {
      key: 'packages',
      trustedKeys: ['name', 'version', 'source', 'own', 'throughDependencies'],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Name a `package` to read one alone.',
    },
    wholeHint: 'Run `bell capabilities --json` in the project for the whole of it.',
  },
  run: async (input, context) =>
  {
    const named = await loadNamedPackage({
      context: context,
      nameText: input.package ?? null,
      commandText: 'bell capabilities',
    });

    if (!named.success)
    {
      return named;
    }

    const listed = await capabilitiesCommand.run({ options: {}, positionals: [] }, context);

    return listed.success && input.package !== undefined
      ? { success: true, value: selectCapabilities(listed.value, named.value) }
      : listed;
  },
});

const selectAudit = (result: AuditAnswer, name: PackageName): AuditAnswer =>
{
  return {
    projectName: result.projectName,
    findings: result.findings.filter((finding) => finding.name === name),
    unchecked: result.unchecked.filter((unchecked) => unchecked.name === name),
    unservedAdvisories: result.unservedAdvisories.filter((unservedName) => unservedName === name),
    youngFixes: result.youngFixes.filter((fix) => fix.name === name),
  };
};

export const auditTool = defineTool({
  name: 'audit',
  title: 'Audit the locked packages',
  description:
    'List what is known to be bad in the locked packages: security advisories, yanked and unpublished versions, and versions the platform did not accept, each with the commands that fix it. Use it after a change of the packages. It asks the registry, changes nothing, starts no compiler, and takes seconds.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  input: {
    package: z.string().optional().describe(
      'Answer the findings of this package of the lockfile alone, such as @acme/http. Leave it out, or name the project, for all.',
    ),
  },
  takesTurn: false,
  plan: {
    // Not youngFixes, whose advisories hold words of a publisher.
    trustedKeys: ['projectName', 'unservedAdvisories'],
    list: {
      key: 'findings',
      // Beside these stand an advisory and a yank, whose words are those of the publisher.
      trustedKeys: [
        'kind',
        'name',
        'version',
        'chain',
        'fixCommands',
        'fixedReleaseAge',
        'reason',
        'list',
        'state',
        'platformRefusal',
        'combinationRefusal',
      ],
      maxCount: ENTRIES_MAX_COUNT,
      hint: 'Name a `package` to read its findings alone.',
    },
    wholeHint: 'Run `bell audit --json` in the project for the whole of it.',
  },
  run: async (input, context) =>
  {
    const named = await loadNamedPackage({
      context: context,
      nameText: input.package ?? null,
      commandText: 'bell audit',
    });

    if (!named.success)
    {
      return named;
    }

    const audited = await auditCommand.run({ options: { fix: false, severity: null }, positionals: [] }, context);

    if (!audited.success)
    {
      return audited;
    }

    // Without the two fields that answer options no call of the tool has.
    const { findings, projectName, unchecked, unservedAdvisories, youngFixes } = audited.value;
    const answer: AuditAnswer = {
      projectName: projectName,
      findings: findings,
      unchecked: unchecked,
      unservedAdvisories: unservedAdvisories,
      youngFixes: youngFixes,
    };

    // An audit finds nothing in the project itself, so findings of it alone would read as a clean project.
    return {
      success: true,
      value: named.value === answer.projectName ? answer : selectAudit(answer, named.value),
    };
  },
});

export const addPackageTool = defineTool({
  name: 'add_package',
  title: 'Add a package',
  description:
    'Add a package of the registry to rattlebell.json, or change the range of one that stands there, and install it. Use it only when the task needs the package. It takes seconds to minutes, since it can compile the source of the package inside the isolation of `bell check` to read what it may do. It adds only what the platform accepted. A refusal is for the person to decide: report it and stop.',
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  input: {
    package: z.string().describe('The package, such as @acme/http, without a version.'),
    range: z.string().optional().describe(
      'A semantic version range, such as ^1.2.0. Leave it out for the newest version that fits the project.',
    ),
  },
  takesTurn: true,
  plan: {
    // Not youngFixes and waitingFixes, whose advisories hold words of a publisher, as advisories does.
    trustedKeys: [
      'added',
      'addedReleaseAgeExclusions',
      'locked',
      'lockfileChanged',
      'downloaded',
      'links',
      'gainedCapabilities',
    ],
    list: null,
    wholeHint: 'Read rattlebell.json and rattlebell.lock, or call `get_project` and `audit` for the state it left.',
  },
  run: async (input, context) =>
  {
    // The name alone first, so an @ in it names no range, and one in the range no other package.
    const name = parseArgumentPackageName(input.package);

    if (!name.success)
    {
      return name;
    }

    const packageText = formatPackageDisplayName(name.value);
    const added = await addCommand.run({
      options: { 'path': null, 'allow-young': false, 'unsafe': false, 'allow-failed-proof': false },
      positionals: [input.range === undefined ? packageText : `${packageText}@${input.range}`],
    }, context);

    if (!added.success)
    {
      return added;
    }

    const { packages, ...install } = added.value.install;
    const answer: AddAnswer = {
      added: added.value.added,
      addedReleaseAgeExclusions: added.value.addedReleaseAgeExclusions,
      ...install,
      locked: findOwnEntry(packages, name.value),
      gainedCapabilities: added.value.capabilities.gained,
      unreadCapabilities: added.value.capabilities.unread,
    };

    return { success: true, value: answer };
  },
});
