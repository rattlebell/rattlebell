// The image the container route runs in: the compiler needs its glibc, and the tool of the toolchain its Python. It has
// no shell, and its default user is root. The digest is that of the linux/amd64 manifest, not of the index over all
// platforms, since the compiler runs on this one alone and an image of another one is no reason to renew the pin; a
// step of apps/cli/RELEASING.md renews it.
export const compilerImage = {
  reference:
    'gcr.io/distroless/python3-debian13@sha256:7c58d360375986c8885f2c1bef8486e1376062d25f6995747a2d8dcef8ce7a60',
  pythonPath: '/usr/bin/python3',
  pathVariable: '/usr/bin:/bin',
} as const;
