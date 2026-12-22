# The image of the platform checker, ghcr.io/rattlebell/checker. Build it from the repository root:
#   docker build --platform linux/amd64 --file apps/checker/Dockerfile .
# See docs/platform-checker.md.
#
# bell check runs Bazel in this image on a machine that is no x86-64 Linux, as a user the image does not know, with a
# read-only root. The programs it needs are listed in the step of .github/actions/verify-checker-image/action.yml
# that starts the image as bell check does.
# Each released CLI pins one version by its digest, so no published version is ever deleted.

# node:24.21.0-trixie-slim, the digest of its linux/amd64 manifest; both stages stand on it.
ARG BASE_IMAGE=node:24.21.0-trixie-slim@sha256:c83040f7e24bacea68e58a0b96a484ba430bf24abb2973eab7ba4701144b7b63

FROM ${BASE_IMAGE} AS build

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /workspace

# The pnpm of the field packageManager, 12.15.0, the one .tool-versions pins.
COPY package.json ./
RUN corepack enable pnpm && pnpm --version

# The store from the lockfile alone, so a change of a source keeps this layer.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

COPY . .
RUN pnpm install --offline --frozen-lockfile --filter 'rattlebell...' --filter '@rattlebell/checker...'

# Writes apps/cli/dist/bell.mjs and apps/cli/THIRD-PARTY-NOTICES, then apps/checker/dist/checker.mjs and
# apps/checker/dist/THIRD-PARTY-NOTICES.
RUN pnpm --filter rattlebell run build && pnpm --filter @rattlebell/checker run build

# The files of the runtime stage, laid out as it holds them. bell reads its version from the package.json one folder
# above its bundle, so it keeps the layout of its npm package. cp -L, since pnpm links the package of Bazelisk. The
# find sets every folder to 0755 and every file to 0644, so the layout is readable to checker whatever umask the build
# ran under; the executables then take 0755.
RUN mkdir -p /stage/opt/rattlebell/bell/dist /stage/opt/bazelisk \
  && cp apps/cli/package.json /stage/opt/rattlebell/bell/ \
  && cp apps/cli/dist/bell.mjs /stage/opt/rattlebell/bell/dist/ \
  && cp apps/checker/dist/checker.mjs LICENSE NOTICE /stage/opt/rattlebell/ \
  && cp apps/cli/THIRD-PARTY-NOTICES /stage/opt/rattlebell/THIRD-PARTY-NOTICES-bell \
  && cp apps/checker/dist/THIRD-PARTY-NOTICES /stage/opt/rattlebell/THIRD-PARTY-NOTICES-checker \
  && cp -L apps/checker/node_modules/@bazel/bazelisk/bazelisk-linux_amd64 /stage/opt/bazelisk/bazelisk \
  && cp -L apps/checker/node_modules/@bazel/bazelisk/LICENSE /stage/opt/bazelisk/LICENSE \
  && find /stage -type d -exec chmod 0755 {} + \
  && find /stage -type f -exec chmod 0644 {} + \
  && chmod 0755 /stage/opt/rattlebell/bell/dist/bell.mjs /stage/opt/bazelisk/bazelisk \
  && ln -s bell/dist/bell.mjs /stage/opt/rattlebell/bell.mjs

FROM ${BASE_IMAGE}

ARG REVISION
LABEL org.opencontainers.image.source="https://github.com/rattlebell/rattlebell" \
  org.opencontainers.image.revision="${REVISION}"

# tini reaps the processes the runner leaves; g++, unzip, and zip are what Bazel's Linux install guide asks for.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends tini ca-certificates g++ unzip zip \
  && rm -rf /var/lib/apt/lists/*

# No setuid or setgid binary stays: checker runs every build, and a build that escaped its sandbox must find no su,
# mount, or other binary that would carry it to another user. The runner needs none of them.
RUN find / -xdev -type f -perm /06000 -exec chmod a-s {} +

# Every bell command, Bazel, and each build action run as checker; the runner alone stays root.
RUN groupadd --gid 10001 checker \
  && useradd --uid 10001 --gid 10001 --create-home --home-dir /home/checker --shell /usr/sbin/nologin checker

COPY --from=build /stage/ /
RUN ln -s /opt/rattlebell/bell.mjs /usr/local/bin/bell && ln -s /opt/bazelisk/bazelisk /usr/local/bin/bazel

# Bazel 9.3.1 in the Bazelisk cache of checker, checked against its SHA-256, so a check needs no download of Bazel.
# USE_BAZEL_VERSION stays unset in the image: at run time the .bazelversion of the Rattle tree picks the version.
USER checker
RUN HOME=/home/checker USE_BAZEL_VERSION=9.3.1 \
  BAZELISK_VERIFY_SHA256=7f775b54bbec487efaf0f49ccda1d2ed02cd34f582edfdd6aeeec76e39ef585c \
  bazel --version

# The runner starts as root and drops to checker for each bell command, so no USER follows.
USER root
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/opt/rattlebell/checker.mjs"]
