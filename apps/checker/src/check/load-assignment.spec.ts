import { CHECK_ASSIGNMENT_FORMAT_VERSION } from '@rattlebell/contract/check-assignment';
import { CHECK_ASSIGNMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { describe, expect, it } from 'vitest';

import { buildSpecHandedEntry, buildSpecPlan, specAddressParts } from '../artifact-entry/handed-entries.fixtures.ts';
import { runningCheck, specAssignmentUrl } from '../run-platform-check.fixtures.ts';
import { loadAssignment } from './load-assignment.ts';

const { handed } = buildSpecHandedEntry(buildSpecPlan('core_text', { core_text: [] }));

const specAssignment = {
  formatVersion: CHECK_ASSIGNMENT_FORMAT_VERSION,
  run: runningCheck,
  entries: { core_text: handed },
};

const loadSpecAssignment = (answer: () => Promise<Response>): ReturnType<typeof loadAssignment> =>
{
  return loadAssignment(answer, specAssignmentUrl);
};

const answerText = (text: string): () => Promise<Response> =>
{
  return () => Promise.resolve(new Response(text));
};

describe('loadAssignment', () =>
{
  it('answers the run and the entries', async () =>
  {
    expect(await loadSpecAssignment(answerText(JSON.stringify(specAssignment)))).toEqual({
      success: true,
      value: specAssignment,
    });
  });

  it('reads one of the largest size, and none that is a byte larger', async () =>
  {
    const text = JSON.stringify(specAssignment).padEnd(CHECK_ASSIGNMENT_MAX_BYTES, ' ');

    expect((await loadSpecAssignment(answerText(text))).success).toBe(true);
    expect(await loadSpecAssignment(answerText(`${text} `))).toEqual({
      success: false,
      error: 'the assignment of the check could not be loaded: it is larger than 33554432 bytes',
    });
  });

  it.each<{ title: string; answer: () => Promise<Response>; error: string; }>([
    {
      title: 'gets no answer',
      answer: () => Promise.reject(new TypeError(`fetch of ${specAssignmentUrl} failed`)),
      error:
        'the assignment of the check could not be loaded: the download got no answer, or one that sends it on to another address',
    },
    {
      title: 'is refused',
      answer: () => Promise.resolve(new Response(specAssignmentUrl, { status: 403 })),
      error: 'the assignment of the check could not be loaded: the download was refused with the status 403',
    },
    {
      title: 'breaks off',
      answer: () =>
      {
        const brokenBody = new ReadableStream({
          pull: (controller) =>
          {
            controller.error(new Error(`The connection to ${specAssignmentUrl} broke.`));
          },
        });

        return Promise.resolve(new Response(brokenBody));
      },
      error: 'the assignment of the check could not be loaded: ',
    },
    {
      title: 'is no UTF-8',
      answer: () => Promise.resolve(new Response(new Uint8Array([0xff, 0xfe]))),
      error: 'the assignment of the check is no UTF-8',
    },
    {
      title: 'has an address that is none of https',
      answer: answerText(JSON.stringify({
        ...specAssignment,
        entries: {
          core_text: { ...handed, document: { ...handed.document, url: specAssignmentUrl.replace('https', 'http') } },
        },
      })),
      error: 'the assignment of the check is not valid: entries.*.document.url: ',
    },
    {
      title: 'is of a later format',
      answer: answerText(JSON.stringify({ ...specAssignment, formatVersion: 99 })),
      error: 'the assignment of the check is not valid: formatVersion: ',
    },
  ])('says why there is none that $title, without an address and a name', async ({ answer, error }) =>
  {
    const loaded = await loadSpecAssignment(answer);

    expect(loaded).toEqual({ success: false, error: expect.stringContaining(error) as unknown });

    for (const secretText of [...specAddressParts, 'core_text'])
    {
      expect(JSON.stringify(loaded)).not.toContain(secretText);
    }
  });
});
