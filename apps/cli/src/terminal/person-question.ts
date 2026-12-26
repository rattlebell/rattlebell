import type { Readable } from 'node:stream';

const LINE_FEED_BYTE = 0x0a;

// Answers the next line without its line break, and null when the input ends before a line break, so a text cut off by
// the end never counts as an answer. Reads bytes, since a chunk can end within a character.
export const readPersonLine = (input: Readable): Promise<string | null> =>
{
  // An input that ended before emits no further event.
  if (input.readableEnded || input.destroyed)
  {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) =>
  {
    const chunks: Buffer[] = [];

    // A paused input no longer keeps the process alive.
    const stopReading = (): void =>
    {
      input.pause();
      input.off('data', readChunk);
      input.off('end', answerNothing);
      input.off('close', answerNothing);
      input.off('error', failReading);
    };

    const readChunk = (chunk: Buffer): void =>
    {
      const lineEnd = chunk.indexOf(LINE_FEED_BYTE);

      if (lineEnd === -1)
      {
        chunks.push(chunk);

        return;
      }

      stopReading();
      chunks.push(chunk.subarray(0, lineEnd));

      const rest = chunk.subarray(lineEnd + 1);

      // What follows the line belongs to the next question.
      if (rest.length > 0)
      {
        input.unshift(rest);
      }

      resolve(Buffer.concat(chunks).toString('utf8').replace(/\r$/u, ''));
    };

    const answerNothing = (): void =>
    {
      stopReading();
      resolve(null);
    };

    const failReading = (error: Error): void =>
    {
      stopReading();
      reject(error);
    };

    input.on('data', readChunk);
    input.on('end', answerNothing);
    input.on('close', answerNothing);
    input.on('error', failReading);
    input.resume();
  });
};
