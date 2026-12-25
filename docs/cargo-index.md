# A package index for cargo rattle

From the repository root, with the workspace installed, choose a new folder.

```sh
node packages/archive/src/example-index.ts /tmp/bell-index
```

This packs the three examples. It gives them a sample owner and a publish date outside the unpublish window. The addresses under `rattlebell.example` stand in for a registry. No server listens there.

In an empty project folder, add the two libraries with the Foundation client.

```sh
cargo rattle add bell_example_shout --index /tmp/bell-index
cargo rattle add bell_example_greeting --index /tmp/bell-index
```

The client reads a record now and checks the archive later. For an offline build, start with the contents of the folder inside the app ZIP, run both adds there, then run these commands.

```sh
mkdir -p target/packages
cp /tmp/bell-index/archives/*/*.zip target/packages/
cargo rattle lock --archives target/packages --offline
cargo rattle build --offline
cargo rattle prove --offline
```

## What the registry keeps

Pass the last file to `buildCargoIndex` as `previous` on each change. Save the ZIP bytes that went with each record. A lock keeps their SHA-256. A fresh folder is a snapshot and cannot recover earlier owner changes or yanks.

A published version can enter after 72 hours. Its dependencies need their exact minimum versions in the index, available and unyanked. A range becomes its lower end. This loses upper bounds and alternatives. The index says nothing about acceptance by the platform checker. Read the omissions before using a snapshot. If two eligible names look alike under the Foundation rules, the snapshot leaves both out. It also leaves out names that resemble a reserved name.

The route contract covers GET under `/index/`. A missing file, including a package under the wrong first two letters, gets an empty 404. Serving these files belongs to the registry.

## What ran

The Foundation validator at `053c5a5` accepted all three records and archives. Its client ran the commands above with the v0.1.0-preview.1 compiler and proof kit in a container without a network. The client bundled with that preview refuses underscores in names. Keep the preview in a container and use it only on these examples.

No run tested the registry over HTTPS, a live 404 or Bazel. The Foundation Bazel extension at that commit rejects the manifest key `requires` and dependencies on crates of another package.
