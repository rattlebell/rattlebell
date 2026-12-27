import { test } from 'node:test';

import { createCheckerFolders, findCheckerUser } from '../src/checker/user.ts';
import { imageCases } from './image-cases.ts';

// Started as root in the built image, this script holds each case of it. No case gets the context of its test, and the
// script reads no argument, so nothing skips one.
const user = await findCheckerUser();

if (!user.success)
{
  throw new Error(`The image has no checker user: ${user.error}.`);
}

await createCheckerFolders(user.value);

for (const [name, holdCase] of Object.entries(imageCases))
{
  await test(name, () => holdCase(user.value));
}
