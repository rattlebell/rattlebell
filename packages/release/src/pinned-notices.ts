import type { PinnedNotice } from './third-party-notices.ts';

// The packages of the AWS SDK for JavaScript that ship no licence file; the others ship the Apache License 2.0 with
// this copyright.
const awsSdkNotice: PinnedNotice = {
  license: 'Apache-2.0',
  text: `Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.

Licensed under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0`,
};

// The notices of bundled packages that ship no licence file, each for the licence it was written for.
export const pinnedNotices: Record<string, PinnedNotice> = {
  '@aws-sdk/credential-provider-http': awsSdkNotice,
  '@aws-sdk/credential-provider-login': awsSdkNotice,
  '@aws-sdk/nested-clients': awsSdkNotice,
  'spdx-exceptions': {
    license: 'CC-BY-3.0',
    text: `Copyright © 2010-2015 Linux Foundation and its Contributors. Licensed under the Creative Commons Attribution
License 3.0 Unported. All other rights are expressly reserved.

https://creativecommons.org/licenses/by/3.0/`,
  },
  'spdx-license-ids': {
    license: 'CC0-1.0',
    text: `Dedicated to the public domain under the Creative Commons Zero v1.0 Universal dedication.

https://creativecommons.org/publicdomain/zero/1.0/`,
  },
};

// The dependencies bundled packages declare whose code reaches no bundle, each with why.
export const codelessDependencies: Record<string, string> = {
  '@aws-sdk/types': 'It holds types alone, which the build erases.',
  '@smithy/fetch-http-handler':
    'The clients of the AWS SDK import it only in their runtime config for the browser, which a bundle for node leaves out.',
  'require-from-string': 'ajv declares it for its standalone code, which no bundle loads.',
  tslib: 'The packages of the AWS SDK declare it, but their ES modules for node import none of its helpers.',
};
