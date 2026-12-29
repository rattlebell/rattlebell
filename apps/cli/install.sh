#!/bin/sh
# Installs bell, the command line of rattlebell, for the current user on macOS or Linux:
#
#   curl -fsSL https://rattlebell.com/install | sh
#   curl -fsSL https://rattlebell.com/install | sh -s -- 0.5.0
#
# It takes the npm package rattlebell and a Node.js of its own, so the machine needs neither npm nor Node.js. Both go to
# $RATTLEBELL_HOME/cli, by default ~/.rattlebell/cli, and links named bell, b, and rattlebell to $RATTLEBELL_BIN_DIR, by
# default ~/.local/bin. It needs no root and edits no startup file of a shell. A second run updates bell.
set -eu

NPM_PACKAGE_URL='https://registry.npmjs.org/rattlebell'

# The Node.js .tool-versions pins, with its lines of https://nodejs.org/dist/v<version>/SHASUMS256.txt.
NODE_VERSION='24.21.0'
NODE_CHECKSUMS='bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057  node-v24.21.0-darwin-arm64.tar.gz
1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097  node-v24.21.0-darwin-x64.tar.gz
724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5  node-v24.21.0-linux-arm64.tar.gz
6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff  node-v24.21.0-linux-x64.tar.gz
3d63405fc65a0d2d2976c1f0bc2fd27bb0bd07212469e705aac3f03ae5ab4c9c  node-v24.21.0-linux-x64-musl.tar.gz'

say() {
  printf '%s\n' "$1"
}

fail() {
  printf 'rattlebell install: %s\n' "$1" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "This script needs $1, which this machine lacks. Install $1 and run it again."
}

download() {
  curl --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' --output "$2" "$1" ||
    fail "The download of $1 failed."
}

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    hash_line="$(sha256sum <"$1")"
  else
    hash_line="$(shasum -a 256 <"$1")"
  fi

  printf '%s\n' "$hash_line" | cut -d ' ' -f 1
}

quote_for_shell() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# A version goes into a URL and a folder name.
validate_version() {
  case "$1" in
    [0-9]*) ;;
    *) fail "\"$1\" is no version such as 0.5.0." ;;
  esac

  case "$1" in
    *[!0-9A-Za-z.-]*) fail "\"$1\" is no version such as 0.5.0." ;;
  esac
}

# Prints the platform as the archives of Node.js name it.
find_platform() {
  case "$(uname -s)" in
    Darwin) system='darwin' ;;
    Linux) system='linux' ;;
    # Git Bash and its kin.
    MINGW* | MSYS* | CYGWIN*) fail "On Windows, run in PowerShell: irm https://rattlebell.com/install.ps1 | iex" ;;
    *) fail "It installs on macOS and Linux only. Elsewhere, run: npm install --global rattlebell" ;;
  esac

  case "$(uname -m)" in
    arm64 | aarch64) architecture='arm64' ;;
    x86_64 | amd64) architecture='x64' ;;
    *) architecture="$(uname -m)" ;;
  esac

  # A shell under Rosetta names the Intel architecture on Apple Silicon.
  if [ "$system" = 'darwin' ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = '1' ]; then
    architecture='arm64'
  fi

  libc=''

  for loader in /lib/ld-musl-*; do
    if [ "$system" = 'linux' ] && [ -e "$loader" ]; then
      libc='-musl'
    fi
  done

  printf '%s\n' "$system-$architecture$libc"
}

install_node() {
  node_name="node-v$NODE_VERSION-$platform"
  node_folder="$cli_folder/$node_name"
  node="$node_folder/bin/node"

  if [ -d "$node_folder" ]; then
    return
  fi

  expected_hash="$(printf '%s\n' "$NODE_CHECKSUMS" | awk -v name="$node_name.tar.gz" '$2 == name { print $1 }')"
  [ -n "$expected_hash" ] ||
    fail "It has no Node.js for $platform. With a Node.js of your own, run: npm install --global rattlebell"

  say "Downloading Node.js $NODE_VERSION, about 55 MB, for bell alone."
  download "https://nodejs.org/dist/v$NODE_VERSION/$node_name.tar.gz" "$staging_folder/node.tar.gz"
  [ "$(hash_file "$staging_folder/node.tar.gz")" = "$expected_hash" ] ||
    fail "The archive of Node.js does not have the SHA-256 this script pins. It was not installed."

  mkdir "$staging_folder/node"
  tar -xzf "$staging_folder/node.tar.gz" -C "$staging_folder/node" --strip-components=1 \
    "$node_name/bin/node" "$node_name/LICENSE"
  "$staging_folder/node/bin/node" --version >/dev/null ||
    fail "Node.js does not start on this machine; the line above says why. On Alpine, run: apk add libstdc++"

  mv "$staging_folder/node" "$node_folder"
}

install_package() {
  download "$NPM_PACKAGE_URL/$requested_version" "$staging_folder/manifest.json"
  version="$("$node" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' \
    "$staging_folder/manifest.json")"
  validate_version "$version"
  package_folder="$cli_folder/rattlebell-$version"

  if [ -d "$package_folder" ]; then
    return
  fi

  say "Downloading bell $version."
  download "$NPM_PACKAGE_URL/-/rattlebell-$version.tgz" "$staging_folder/package.tgz"
  "$node" -e '
    const { createHash } = require("node:crypto");
    const { readFileSync } = require("node:fs");
    const manifest = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const hash = createHash("sha512").update(readFileSync(process.argv[2])).digest("base64");
    process.exitCode = manifest.dist.integrity === "sha512-" + hash ? 0 : 1;
  ' "$staging_folder/manifest.json" "$staging_folder/package.tgz" ||
    fail "The tarball of bell $version does not match the integrity npm records for it. It was not installed."

  mkdir "$staging_folder/package"
  tar -xzf "$staging_folder/package.tgz" -C "$staging_folder/package" --strip-components=1
  mv "$staging_folder/package" "$package_folder"
}

# Before anything is downloaded: a file of another install, such as one of npm, is never replaced.
check_links() {
  for name in bell b rattlebell; do
    link="$bin_folder/$name"

    if [ ! -e "$link" ] && [ ! -L "$link" ]; then
      continue
    fi

    case "$(readlink "$link" || true)" in
      */cli/bell) ;;
      *) fail "$link exists and is not of this script. Remove it, or set RATTLEBELL_BIN_DIR to another folder." ;;
    esac
  done
}

link_commands() {
  launcher="$cli_folder/bell"

  {
    say '#!/bin/sh'
    # bell names itself as it was called, and the path of its script does not say so.
    say "export RATTLEBELL_CALLED_AS=\"\${0##*/}\""
    say "exec $(quote_for_shell "$node") $(quote_for_shell "$package_folder/dist/bell.mjs") \"\$@\""
  } >"$staging_folder/bell"
  chmod 755 "$staging_folder/bell"
  RATTLEBELL_UPDATE_NOTICE=off "$staging_folder/bell" --version >/dev/null || fail "bell $version does not start."
  mv -f "$staging_folder/bell" "$launcher"

  for name in bell b rattlebell; do
    ln -sf "$launcher" "$bin_folder/$name"
  done
}

remove_other_versions() {
  for folder in "$cli_folder"/node-v* "$cli_folder"/rattlebell-*; do
    case "$folder" in
      "$node_folder" | "$package_folder") ;;
      *) rm -rf "$folder" ;;
    esac
  done
}

report_install() {
  say "Installed bell $version as $bin_folder/bell."
  found="$(command -v bell || true)"

  # The PATH may spell the folder in another way, such as with a doubled slash or through a link.
  if [ -n "$found" ] && [ "$(cd "$(dirname "$found")" && pwd -P)" = "$(cd "$bin_folder" && pwd -P)" ]; then
    return
  fi

  case ":$PATH:" in
    *":$bin_folder:"* | *":$bin_folder/:"*) ;;
    *)
      say "$bin_folder is not in your PATH. Add this line to the startup file of your shell:"
      say "  export PATH=$(quote_for_shell "$bin_folder"):\"\$PATH\""
      ;;
  esac

  # Under WSL2 it can be a bell of Windows, whose folders the PATH holds too.
  if [ -n "$found" ]; then
    say "Your PATH finds another bell first: $found"
  fi
}

main() {
  requested_version="${1:-latest}"

  if [ "$requested_version" != 'latest' ]; then
    validate_version "$requested_version"
  fi

  require_command curl
  require_command tar
  platform="$(find_platform)"

  home_folder="${RATTLEBELL_HOME:-$HOME/.rattlebell}"
  bin_folder="${RATTLEBELL_BIN_DIR:-$HOME/.local/bin}"
  # The folder also holds the credentials of bell, so a new one is for its owner alone, as bell creates it.
  (umask 077 && mkdir -p "$home_folder")
  mkdir -p "$home_folder/cli" "$bin_folder"
  cli_folder="$(cd "$home_folder/cli" && pwd)"
  bin_folder="$(cd "$bin_folder" && pwd)"
  check_links

  # On the file system of the install, so each part moves into place whole.
  staging_folder="$(mktemp -d "$cli_folder/.staging.XXXXXX")"
  trap 'rm -rf "$staging_folder"' EXIT
  trap 'exit 1' HUP INT TERM

  install_node
  install_package
  link_commands
  remove_other_versions
  report_install
}

# The last line, so a download of this script that breaks off runs nothing.
main "$@"
