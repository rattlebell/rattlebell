// The container route runs in it, since the compiler needs its glibc and the tool of the toolchain its Python.
export const compilerImage = {
  // By the digest of its linux/amd64 manifest, not of the index over all platforms; a step of RELEASING.md renews it.
  reference:
    'gcr.io/distroless/python3-debian13@sha256:7c58d360375986c8885f2c1bef8486e1376062d25f6995747a2d8dcef8ce7a60',
  pythonPath: '/usr/bin/python3',
  pathVariable: '/usr/bin:/bin',
} as const;
