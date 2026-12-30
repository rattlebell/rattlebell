# Releasing the extension

A tag is the whole release: it starts the workflow `Publish VS Code extension`, `.github/workflows/publish-vscode.yml`, which publishes one `.vsix` to the Visual Studio Marketplace and to Open VSX. VS Code takes extensions from the first, Cursor and other editors built on VS Code from the second. [The first version at Open VSX](#once-the-first-version-at-open-vsx) is still to come.

The id of the extension is `rattlebell.rattlebell` at both stores: the field `publisher` in `apps/vscode/package.json`, and the name that `apps/vscode/build.ts` writes into the packed manifest. Neither changes after the first release, because a store takes another id for another extension.

## Once: the publisher at each store

- **Marketplace:** the publisher `rattlebell` on the [management page](https://marketplace.visualstudio.com/manage/publishers/). A Microsoft account signs in there, and more accounts can join the publisher as members.
- **Open VSX:** the namespace `rattlebell`. It takes an account at the Eclipse Foundation that names the GitHub account, and the Publisher Agreement, signed in the [profile](https://open-vsx.org/user-settings/profile). Whoever creates the namespace may publish to it but does not own it. The ownership takes [a claim](https://github.com/EclipseFdn/open-vsx.org/issues/18131), and it matters twice: only an owner registers a trusted publisher, and an extension that is in the Marketplace too stays under review at Open VSX until an owner publishes it.

## Once: the environment on GitHub

The job `publish` runs in the environment `vscode-stores`, which lets in the tags `vscode-v*` alone, and both stores trust no run outside it. Without that limit, a branch that changes the workflow could publish. Make it before the first tag, since GitHub makes a missing environment by itself, open to every branch:

```sh
echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' |
  gh api --method PUT repos/rattlebell/rattlebell/environments/vscode-stores --input -
gh api --method POST repos/rattlebell/rattlebell/environments/vscode-stores/deployment-branch-policies -f name='vscode-v*' -f type=tag
```

## Once: the first version at Open VSX

Open VSX registers a trusted publisher only for an extension with an active version, so the first version goes up by hand. That waits for the ownership of the namespace, whose [claim](#once-the-publisher-at-each-store) is not granted yet.

Until the steps below are done, the job `publish to Open VSX` fails at every tag, while `publish to the Visual Studio Marketplace` publishes. That is expected: leave the failed job alone, since a rerun fails the same way.

Once the ownership is granted:

1. Download the file of the run of the latest tag `vscode-v*`:

   ```sh
   gh run list --workflow publish-vscode.yml
   gh run download <run id> --name rattlebell-vscode
   ```

   GitHub deletes an artifact after some time. When it is gone, start a run that packs and tests the file again from that tag and publishes nothing, and download the file once the run passed:

   ```sh
   gh workflow run vscode.yml --ref vscode-v<version>
   gh run list --workflow vscode.yml
   gh run download <run id> --name rattlebell-vscode
   ```

2. Upload `rattlebell-vscode.vsix` in the browser, at [Open VSX](https://open-vsx.org) under Publish, Publish Extension.
3. Wait until the store shows the version, then register the trusted publisher there, as the next section says. The next version is the first the workflow publishes to Open VSX.
4. Name Open VSX in `README.md`, and in `docs/vscode.md`, which says until then that the extension is not there. In the same change, delete this section and the two places that link it, at the top and under [When a job fails](#when-a-job-fails), because from then on a failed job for Open VSX is a fault.

## Once: the trusted publisher at each store

Both stores take a version from the workflow through trusted publishing, with no token stored anywhere.

- **Marketplace:** on the management page, open the publisher, select Trusted Publishing, expand Create, and enter:

  | Field            | Value                 |
  | ---------------- | --------------------- |
  | Policy name      | a name of your choice |
  | Repository owner | `rattlebell`          |
  | Repository       | `rattlebell`          |
  | Workflow         | `publish-vscode.yml`  |
  | Environment      | `vscode-stores`       |

- **Open VSX:** under [Trusted Publishers](https://open-vsx.org/user-settings/trusted-publishers), pick the namespace and the provider GitHub Actions, and enter:

  | Field                     | Value                |
  | ------------------------- | -------------------- |
  | Organization or User name | `rattlebell`         |
  | Repository name           | `rattlebell`         |
  | Workflow filename         | `publish-vscode.yml` |
  | Environment name          | `vscode-stores`      |

With the environment, both trust the workflow for a tag `vscode-v*` alone. Whoever may push such a tag may release the extension.

## 1. The version

Set `version` in `apps/vscode/package.json` to the new version, and merge it into main through a pull request. The version is three numbers, without a prerelease part, which the Marketplace refuses.

## 2. The tag

No pull request and no push to main runs a check. To find a fault before the tag, pack and test the extension by hand on main:

```sh
gh workflow run vscode.yml --ref main
```

On main, at the merged commit of the version, from the root of the repository:

```sh
git tag vscode-v<version>
git push origin vscode-v<version>
```

The jobs of the run:

- `check` runs `pnpm run check`, and holds the tag to the version in `apps/vscode/package.json` and its commit to main.
- `extension` calls the workflow `VS Code extension`, which packs the `.vsix` and tests it in the lowest VS Code the extension takes.
- `publish` runs once for each store, on that file.

## When a job fails

- **`check` or `extension`:** nothing was published. Delete the tag, fix the cause through a pull request, and tag its merged commit.
- **`publish`:** look at the store first. Where it lacks the version, run the job again through "Re-run failed jobs"; the other store is not touched. Where it holds the version, the upload went through and only its answer was lost: a rerun fails, because no store takes a version twice, and nothing is left to do.
- **`publish to Open VSX`, before [its first version](#once-the-first-version-at-open-vsx):** it fails at every tag, as expected. Leave it.

Both stores scan an upload before they show it, so a new version can take a while to appear.

## The icon

The stores take no SVG, so `icon.png` is drawn from `icon.svg`. After a change of the SVG, on a Mac, in `apps/vscode`:

```sh
sips -s format png -z 256 256 icon.svg --out icon.png
```
