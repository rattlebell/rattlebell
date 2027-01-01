# The image of the platform checker. The registry builds it from this source and nothing publishes it. Build it from the
# repository root, with no git history, no build argument, and no secret:
#   docker build --platform linux/amd64 --file apps/checker/Dockerfile .
# See docs/platform-checker.md.

# Each by the digest of its linux/amd64 manifest: node:24.21.0-trixie-slim and debian:trixie-20261218-slim.
ARG NODE_IMAGE=node:24.21.0-trixie-slim@sha256:c83040f7e24bacea68e58a0b96a484ba430bf24abb2973eab7ba4701144b7b63
ARG DEBIAN_IMAGE=debian:trixie-20261218-slim@sha256:110eb7328fd5fe79e6ffe98b9049db1d444f645f6978f5b3575aefdf998d4dea

FROM ${NODE_IMAGE} AS build

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /workspace

# The pnpm of the field packageManager, 12.15.0, the one .tool-versions pins.
COPY package.json ./
RUN corepack enable pnpm && pnpm --version

# The store from the lockfile alone, so a change of a source keeps this layer.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

# The build of the checker reads the version of bell in apps/cli/package.json, so the whole repository stands here.
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter '@rattlebell/checker...'

# Writes apps/checker/dist/checker.mjs and apps/checker/dist/THIRD-PARTY-NOTICES.
RUN pnpm --filter @rattlebell/checker run build

# The files of the runtime stage, laid out as it holds them. Of Node.js it takes the executable alone, without npm and
# corepack. The find sets every folder to 0755 and every file to 0644, so the user checker can read them whatever umask
# the build ran under; the two programs then take 0755.
RUN mkdir -p /stage/opt/rattlebell /stage/usr/local/bin \
  && cp apps/checker/dist/checker.mjs apps/checker/dist/THIRD-PARTY-NOTICES LICENSE NOTICE /stage/opt/rattlebell/ \
  && cp apps/checker/src/checker/start-confined.py /stage/opt/rattlebell/ \
  && cp packages/proof-system/src/cargo-rattle/take-crates.py /stage/opt/rattlebell/ \
  && cp /usr/local/LICENSE /stage/opt/rattlebell/LICENSE-node \
  && cp /usr/local/bin/node /stage/usr/local/bin/node \
  && find /stage -type d -exec chmod 0755 {} + \
  && find /stage -type f -exec chmod 0644 {} + \
  && chmod 0755 /stage/usr/local/bin/node /stage/opt/rattlebell/start-confined.py

FROM ${DEBIAN_IMAGE}

LABEL org.opencontainers.image.source="https://github.com/rattlebell/rattlebell"

# cargo-rattle runs on Python 3.11 or later and imports modules python3-minimal lacks. tini reaps the processes a check
# leaves. No setuid or setgid binary stays: checker runs every proof, and a program that escaped the tool must find no
# su, mount, or other binary that would carry it to another user. The runner needs none of them.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends python3 tini \
  && rm -rf /var/lib/apt/lists/* \
  && find / -xdev -type f -perm /06000 -exec chmod a-s {} +

# The prover process and all it starts run as checker, started by start-confined.py; the runner alone stays root. The home
# belongs to root too, so checker replaces nothing the runner puts there. It writes to the folders work and tmp alone,
# which the runner makes in it for each check.
RUN groupadd --gid 10001 checker \
  && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /home/checker --shell /usr/sbin/nologin checker \
  && mkdir --mode 0755 /home/checker

COPY --from=build /stage/ /

# The runner starts as root and hands the proof to checker, so no USER follows.
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/opt/rattlebell/checker.mjs"]
