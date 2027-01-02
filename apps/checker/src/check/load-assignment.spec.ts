import type { Result } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { CHECK_ASSIGNMENT_FORMAT_VERSION } from '@rattlebell/contract/check-assignment';
import { CHECK_ASSIGNMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { describe, expect, it } from 'vitest';

import { buildSpecHandedEntry, buildSpecPlan, specAddressParts } from '../artifact-entry/handed-entries.fixtures.ts';
import { runningCheck, specAssignmentUrl } from '../run-platform-check.fixtures.ts';
import { loadAssignment, loadSignedAssignment } from './load-assignment.ts';

const { handed } = buildSpecHandedEntry(buildSpecPlan('core_text', { core_text: [] }));

const specAssignment = {
  formatVersion: CHECK_ASSIGNMENT_FORMAT_VERSION,
  run: runningCheck,
  entries: { core_text: handed },
};

type SpecAnswer = {
  answer: () => Promise<Response>;
  // That the check was started with.
  integrity: Integrity;
};

const loadSpecAssignment = ({ answer, integrity }: SpecAnswer): ReturnType<typeof loadAssignment> =>
{
  return loadAssignment(answer, { url: specAssignmentUrl, integrity: integrity });
};

const answerBytes = (bytes: Uint8Array<ArrayBuffer>): SpecAnswer =>
{
  return { answer: () => Promise.resolve(new Response(bytes)), integrity: computeIntegrity(bytes) };
};

const answerText = (text: string): SpecAnswer =>
{
  return answerBytes(new TextEncoder().encode(text));
};

const assignmentAnswer = answerText(JSON.stringify(specAssignment));

describe('loadAssignment', () =>
{
  it('answers the run and the entries', async () =>
  {
    expect(await loadSpecAssignment(assignmentAnswer)).toEqual({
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

  it.each<{ title: string; answer: SpecAnswer; error: string; }>([
    {
      title: 'gets no answer',
      answer: {
        ...assignmentAnswer,
        answer: () => Promise.reject(new TypeError(`fetch of ${specAssignmentUrl} failed`)),
      },
      error:
        'the assignment of the check could not be loaded: the download got no answer, or one that sends it on to another address',
    },
    {
      title: 'is refused',
      answer: {
        ...assignmentAnswer,
        answer: () => Promise.resolve(new Response(specAssignmentUrl, { status: 403 })),
      },
      error: 'the assignment of the check could not be loaded: the download was refused with the status 403',
    },
    {
      title: 'breaks off',
      answer: {
        ...assignmentAnswer,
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
      },
      error: 'the assignment of the check could not be loaded: ',
    },
    {
      title: 'is another one, though it is valid',
      answer: {
        ...answerText(JSON.stringify({ ...specAssignment, entries: {} })),
        integrity: assignmentAnswer.integrity,
      },
      error: 'the assignment of the check is not the one the check was started with',
    },
    {
      title: 'is another one, which nothing parses',
      answer: { ...answerText('no json'), integrity: assignmentAnswer.integrity },
      error: 'the assignment of the check is not the one the check was started with',
    },
    {
      title: 'is no UTF-8',
      answer: answerBytes(new Uint8Array([0xff, 0xfe])),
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

describe('loadSignedAssignment', () =>
{
  const sampleAnswer = answerText('a sample');

  it.each<{ title: string; answer: SpecAnswer; loaded: Result<string, string>; }>([
    {
      title: 'answers what the parse of the task reads',
      answer: sampleAnswer,
      loaded: { success: true, value: 'A SAMPLE' },
    },
    {
      title: 'says what the parse of the task refuses',
      answer: answerText('no kind'),
      loaded: { success: false, error: 'the assignment of the sample is not valid: kind: missing' },
    },
    {
      title: 'hands the parse no other assignment than the task was started with',
      answer: { ...answerText('another sample'), integrity: sampleAnswer.integrity },
      loaded: {
        success: false,
        error: 'the assignment of the sample is not the one the sample was started with',
      },
    },
  ])('$title', async ({ answer, loaded }) =>
  {
    const assignment = await loadSignedAssignment<string>({
      fetch: answer.answer,
      signedAssignment: { url: specAssignmentUrl, integrity: answer.integrity },
      taskText: 'sample',
      parse: (text) =>
      {
        return text.endsWith('sample')
          ? { success: true, value: text.toUpperCase() }
          : { success: false, error: 'kind: missing' };
      },
    });

    expect(assignment).toEqual(loaded);
  });
});
