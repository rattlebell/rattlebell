# Releasing the extension

Nothing is published yet: the extension is in neither the Visual Studio Marketplace nor Open VSX, and no workflow publishes it. This page says how a release would go. The job `vscode` of the workflow `CI`, `.github/workflows/ci.yml`, packs the `.vsix` on each run, for a tag of the CLI or by hand, and keeps it as the artifact `rattlebell-vscode`.

## Open: the publisher

The publisher is not decided. Its one place is the field `publisher` in `apps/vscode/package.json`, and the value there now is a placeholder. The id of the extension is `<publisher>.rattlebell-vscode`, so settle the publisher before the first release: a Marketplace publisher never changes its id.

## Once: the publisher at each store

- **Marketplace:** create the publisher on its [management page](https://marketplace.visualstudio.com/manage/publishers/), with the ID that `publisher` names.
- **Open VSX:** sign the Publisher Agreement of the Eclipse Foundation, which takes an account there, as [its guide](https://github.com/eclipse/openvsx/wiki/Publishing-Extensions) describes. Then create the namespace of the same name, with an access token made for this one step. Delete the token after it:

  ```sh
  pnpm dlx ovsx@1.5.0 create-namespace <publisher> -p <token>
  ```

  Creating a namespace does not make you its verified owner. Claim the ownership, since only an owner registers a trusted publisher.

## Once: the trusted publisher at each store

Both stores take a version from a workflow of GitHub Actions through trusted publishing, with no token stored anywhere. The workflow has to be written first; its file name goes into both.

- **Marketplace:** on the management page, open the publisher, select Trusted Publishing, expand Create, and enter:

  | Field            | Value                         |
  | ---------------- | ----------------------------- |
  | Policy name      | a name of your choice         |
  | Repository owner | `rattlebell`                  |
  | Repository       | `rattlebell`                  |
  | Workflow         | the file name of the workflow |
  | Environment      | left empty                    |

- **Open VSX:** register the same repository and workflow under [trusted publishers](https://open-vsx.org/user-settings/trusted-publishers).

## 1. The version

Set `version` in `apps/vscode/package.json` to the new version, and merge it into main through a pull request.

## 2. The publish

The workflow would have three jobs, in the way of `publish-cli.yml`:

- One packs the `.vsix` with the script `package`, as CI does, and hands it on as an artifact. It runs the code of every dependency, so it holds no token.
- One publishes that file to the Marketplace, and one publishes the same file to Open VSX. Each has the permission `id-token: write`, and builds nothing.

The two commands, where `<file>` is the path of the `.vsix`:

```sh
pnpm --filter rattlebell-vscode exec vsce publish --oidc --packagePath <file>
pnpm dlx ovsx@1.5.0 publish --trusted-publishing --packagePath <file>
```

`vsce` takes `--oidc` from version 4 on, and refuses it together with `--pat`. The `ovsx` of version 1.5.0 has `--trusted-publishing`, and fails with it where it gets no OIDC token. `--skip-duplicate` of both passes over a version the store already holds, so a job that failed can run again.

## Not checked yet

The flags are read from the help of `vsce` 4.1.1 and `ovsx` 1.5.0, and the steps at the stores from their documentation. No publish was tried. Open are:

- whether the publisher in `package.json` is free at both stores;
- whether each store takes the first version of a new extension through trusted publishing, or wants that one by hand;
- which fields the form of Open VSX asks for.

## The licence

The build copies `LICENSE` and `NOTICE` from the root of the repository into `apps/vscode` and writes `THIRD-PARTY-NOTICES` there, all ignored by git, so the `.vsix` ships them beside the bundle. It fails when a bundled package has no notice; [the part on the CLI](../cli/RELEASING.md#the-licence) says how the notices are found.
