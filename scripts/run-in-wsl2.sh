#!/usr/bin/env bash
# Runs bell in Ubuntu under WSL2 as a user does, from the install to a proof. One call per stage, in this order, each in
# a login shell, so it meets the PATH a user has:
#
#   bash --login scripts/run-in-wsl2.sh install
#   bash --login scripts/run-in-wsl2.sh project <folder>
#   bash --login scripts/run-in-wsl2.sh lf-clone <folder>
#   bash --login scripts/run-in-wsl2.sh crlf-clone <folder>
#   bash --login scripts/run-in-wsl2.sh wrong-clock
#
# It needs a bell on Windows, from `npm install --global rattlebell`, and apps/cli/dist/bell.mjs, which
# `pnpm --filter rattlebell run build` makes. A relative folder counts from the home folder. It ends at the first command
# that fails. The clones, which Git for Windows makes between the stages, stand in .github/workflows/wsl2.yml.
#
# A backtick is Markdown here, and what else stands in single quotes is for another shell to expand.
# shellcheck disable=SC2016
set -euo pipefail

export RATTLEBELL_UPDATE_NOTICE=off
checkout_folder="$(cd "$(dirname "$0")/.." && pwd)"
summary_file="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

fail() {
  printf 'run-in-wsl2: %s\n' "$1" >&2
  exit 1
}

require_text() {
  [[ "$1" == *"$2"* ]] || fail "Expected \"$2\" in: $1"
}

# Runs a command, prints its time, since the log of a run does not hold its summary, and adds a row to the table there.
measure() {
  printf '\n$ %s\n' "$*"
  local started="${EPOCHREALTIME/[.,]/}"
  "$@"
  local tenths=$(((${EPOCHREALTIME/[.,]/} - started) / 100000))
  local time_text="$((tenths / 10)).$((tenths % 10)) s"
  printf 'took %s\n' "$time_text"
  printf '| `%s` | %s |\n' "$*" "$time_text" >>"$summary_file"
}

install_bell() {
  uname --kernel-release
  [[ "$(uname --kernel-release)" == *-microsoft-standard-WSL2* ]] || fail 'This is no WSL2.'
  grep --quiet --word-regexp avx2 /proc/cpuinfo || fail 'The processor has no AVX2.'
  grep --max-count=1 'model name' /proc/cpuinfo
  free --mebi
  python3 --version

  local other_bell report
  other_bell="$(command -v bell || true)"
  [[ "$other_bell" == /mnt/* ]] || fail 'The PATH holds no bell of Windows.'
  report="$(sh "$checkout_folder/apps/cli/install.sh")"
  printf '%s\n' "$report"
  require_text "$report" "$HOME/.local/bin is not in your PATH."
  require_text "$report" "Your PATH finds another bell first: $other_bell"

  [ "$(bash --login -c 'command -v bell')" = "$HOME/.local/bin/bell" ] || fail 'A new shell finds another bell.'

  # install.sh takes bell from npm alone, so the one of the checkout takes its place.
  cp "$checkout_folder/apps/cli/dist/bell.mjs" "$HOME"/.rattlebell/cli/rattlebell-*/dist/bell.mjs
  export PATH="$HOME/.local/bin:$PATH"

  # Here, so no time below holds the download of the toolchain.
  cd "$(mktemp --directory)"
  bell new --bin first_program
  cd first_program
  bell toolchain install --proof-kit
}

run_project() {
  local folder="$1"
  printf '| Command in `%s` | Time |\n| --- | --- |\n' "$folder" >>"$summary_file"
  mkdir --parents "$(dirname "$folder")"
  cd "$(dirname "$folder")"
  measure bell new --bin "$(basename "$folder")"
  cd "$(basename "$folder")"
  measure bell add bell_example_shout
  [ -L .rattlebell/crates/bell_example_shout ] || fail 'The package is not linked.'
  cat >>src/main.rt <<'EOF'

#[cfg(test)]
mod tests {
    use super::double;

    #[test]
    fn doubles_a_number() {
        assert_eq!(double(21), 42);
    }
}
EOF
  measure bell build
  measure bell build
  measure bell test
  measure bell run
  require_text "$(bell run)" 'Twice 21 is 42.'
  measure bell check
  measure bell check
  measure bell check
  ls -l --all . .rattlebell/crates .rattlebell/build
}

# A clone Git for Windows made of a project whose .gitattributes keeps LF.
check_lf_clone() {
  cd "$1"
  ! grep --quiet $'\r' proofs/Lib.antt || fail 'The clone holds CRLF.'
  bell install
  bell check
}

# One it made of a project without that file.
check_crlf_clone() {
  local output status=0
  cd "$1"
  grep --quiet $'\r' proofs/Lib.antt || fail 'The clone holds no CRLF.'
  bell install
  bell run
  output="$(bell check)" || status=$?
  printf '%s\nexit status %d\n' "$output" "$status"
  [ "$status" -eq 2 ] || fail 'The clone is not refused.'
  require_text "$output" 'use LF line endings'
}

# The time Linux started at, by its clock. It moves only when somebody sets the clock.
start_time() {
  local uptime
  read -r uptime _ </proc/uptime
  printf '%d' "$(($(date +%s) - ${uptime%.*}))"
}

# WSL2 sets a wrong clock right by itself, one that is behind, as after a sleep of the machine, and one that is ahead.
# bell has to name the clock for as long as it is wrong.
check_wrong_clock() {
  local days output right_start_time seconds
  right_start_time="$(start_time)"

  clock_is_wrong() {
    local offset=$(($(start_time) - right_start_time))
    [ "${offset#-}" -gt 60 ]
  }

  for days in '400 days ago' '400 days'; do
    sudo date --set="$days"
    output="$(bell toolchain ls 2>&1 || true)"
    printf '%s\n' "$output"
    ! clock_is_wrong || require_text "$output" 'by the clock of this machine'
    seconds=0

    while clock_is_wrong; do
      [ "$seconds" -lt 60 ] || fail 'The clock stays wrong.'
      sleep 1
      seconds=$((seconds + 1))
    done

    printf 'The clock is right again, %d s after bell ended: ' "$seconds"
    date
  done

  bell toolchain ls
}

cd "$HOME"

case "${1:-}" in
  install) install_bell ;;
  project) run_project "$2" ;;
  lf-clone) check_lf_clone "$2" ;;
  crlf-clone) check_crlf_clone "$2" ;;
  wrong-clock) check_wrong_clock ;;
  *) fail 'Name a stage as the head of this script lists them.' ;;
esac
