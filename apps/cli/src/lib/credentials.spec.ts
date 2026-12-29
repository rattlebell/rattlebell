import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CredentialsStore } from './credentials.ts';

import { getSpecError } from '../testing/bell-result.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createCredentialsStore, CREDENTIALS_FILE_NAME } from './credentials.ts';

const REGISTRY_URL = 'https://rattlebell.com';
const OTHER_REGISTRY_URL = 'https://registry.example.com';
const SECRET_TOKEN = 'bell_cli_secret_do_not_leak';

type CredentialsFixture = {
  folderPath: string;
  filePath: string;
  store: CredentialsStore;
};

// The file sits in a folder that does not exist yet, so a save has to create it.
const createCredentialsFixture = async (): Promise<CredentialsFixture> =>
{
  const folderPath = await createTemporaryFolder();
  const filePath = join(folderPath, 'home', CREDENTIALS_FILE_NAME);

  return { folderPath: folderPath, filePath: filePath, store: createCredentialsStore(filePath) };
};

describe('createCredentialsStore', () =>
{
  it('loads the token it saved, apart for each registry', async () =>
  {
    const fixture = await createCredentialsFixture();

    expect(await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' })).toEqual({
      success: true,
      value: null,
    });
    await fixture.store.saveToken({ registryUrl: OTHER_REGISTRY_URL, token: 'bell_cli_two' });

    expect(await fixture.store.loadToken(REGISTRY_URL)).toEqual({ success: true, value: 'bell_cli_one' });
    expect(await fixture.store.loadToken(OTHER_REGISTRY_URL)).toEqual({ success: true, value: 'bell_cli_two' });
  });

  it('writes the file as JSON with two-space indent and a final newline', async () =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });

    expect(await readFile(fixture.filePath, 'utf8')).toBe(`{
  "registries": {
    "https://rattlebell.com": {
      "token": "bell_cli_one"
    }
  }
}
`);
  });

  it.skipIf(process.platform === 'win32')('creates the file with mode 0600 in a new folder with mode 0700', async () =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });

    expect(await loadPermissionBits(fixture.filePath)).toBe(0o600);
    expect(await loadPermissionBits(join(fixture.folderPath, 'home'))).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')('leaves mode 0600 when it replaces a file of mode 0644', async () =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });
    await chmod(fixture.filePath, 0o644);

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_two' });

    expect(await loadPermissionBits(fixture.filePath)).toBe(0o600);
  });

  it('answers null with no file and for a registry without an entry', async () =>
  {
    const fixture = await createCredentialsFixture();

    expect(await fixture.store.loadToken(REGISTRY_URL)).toEqual({ success: true, value: null });

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });

    expect(await fixture.store.loadToken(OTHER_REGISTRY_URL)).toEqual({ success: true, value: null });
  });

  it('deletes the token of one registry and keeps the other', async () =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });
    await fixture.store.saveToken({ registryUrl: OTHER_REGISTRY_URL, token: 'bell_cli_two' });

    expect(await fixture.store.deleteToken(REGISTRY_URL)).toEqual({ success: true, value: null });

    expect(await fixture.store.loadToken(REGISTRY_URL)).toEqual({ success: true, value: null });
    expect(await fixture.store.loadToken(OTHER_REGISTRY_URL)).toEqual({ success: true, value: 'bell_cli_two' });
  });

  it('deletes with success when there is no file or no entry', async () =>
  {
    const fixture = await createCredentialsFixture();

    expect(await fixture.store.deleteToken(REGISTRY_URL)).toEqual({ success: true, value: null });

    await fixture.store.saveToken({ registryUrl: OTHER_REGISTRY_URL, token: 'bell_cli_two' });

    expect(await fixture.store.deleteToken(REGISTRY_URL)).toEqual({ success: true, value: null });
    expect(await fixture.store.loadToken(OTHER_REGISTRY_URL)).toEqual({ success: true, value: 'bell_cli_two' });
  });

  it.each([
    ['text that is not JSON', `{"registries": {"${REGISTRY_URL}": {"token": "${SECRET_TOKEN}"`],
    ['JSON of the wrong shape', `{"registries": [], "token": "${SECRET_TOKEN}"}`],
    ['an entry without a token', `{"registries": {"${REGISTRY_URL}": {"secret": "${SECRET_TOKEN}"}}}`],
    ['an entry with an empty token', `{"registries": {"${REGISTRY_URL}": {"token": ""}}, "note": "${SECRET_TOKEN}"}`],
  ])('answers invalid-credentials for %s and quotes none of it', async (_name, text) =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: OTHER_REGISTRY_URL, token: 'bell_cli_two' });
    await writeFile(fixture.filePath, text);

    const loaded = await fixture.store.loadToken(REGISTRY_URL);
    const saved = await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });
    const deleted = await fixture.store.deleteToken(REGISTRY_URL);

    expect(loaded).toMatchObject({ success: false, error: { code: 'invalid-credentials' } });
    expect(saved).toMatchObject({ success: false, error: { code: 'invalid-credentials' } });
    expect(deleted).toMatchObject({ success: false, error: { code: 'invalid-credentials' } });
    expect(getSpecError(loaded).message).toContain(fixture.filePath);
    expect(JSON.stringify(loaded)).not.toContain(SECRET_TOKEN);
    expect(await readFile(fixture.filePath, 'utf8')).toBe(text);
  });

  it('answers invalid-credentials with the system code when the path is a folder', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const folderStore = createCredentialsStore(folderPath);

    const loaded = await folderStore.loadToken(REGISTRY_URL);

    expect(loaded).toMatchObject({ success: false, error: { code: 'invalid-credentials' } });
    expect(loaded.success === false && loaded.error.message).toContain('EISDIR');
  });

  it('keeps unknown keys of the root and of an entry when it saves another registry', async () =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });
    await writeFile(
      fixture.filePath,
      JSON.stringify({ version: 2, registries: { [REGISTRY_URL]: { token: 'bell_cli_one', scope: 'publish' } } }),
    );

    await fixture.store.saveToken({ registryUrl: OTHER_REGISTRY_URL, token: 'bell_cli_two' });

    expect(JSON.parse(await readFile(fixture.filePath, 'utf8'))).toEqual({
      version: 2,
      registries: {
        [REGISTRY_URL]: { token: 'bell_cli_one', scope: 'publish' },
        [OTHER_REGISTRY_URL]: { token: 'bell_cli_two' },
      },
    });
  });

  it('leaves no temporary file in the folder after a save', async () =>
  {
    const fixture = await createCredentialsFixture();

    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_one' });
    await fixture.store.saveToken({ registryUrl: REGISTRY_URL, token: 'bell_cli_two' });

    expect(await readdir(join(fixture.folderPath, 'home'))).toEqual([CREDENTIALS_FILE_NAME]);
  });
});
