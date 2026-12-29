. "$(dirname "$0")/common.sh"

facts
timed sh "$checkout/apps/cli/install.sh"
export PATH="$HOME/.local/bin:$PATH"

run_project() {
  cd "$1" || return
  printf '\n######## %s\n' "$1"
  timed bell install
  timed bell build
  timed bell build
  timed bell build --release
  timed bell run
  peaked bell check
  peaked bell check
  timed bell prove
  timed bell prove
  ls -la .rattlebell .rattlebell/build
}

cp -r "$checkout/.github/wsl2-probe/twice" "$HOME/twice"
cd "$HOME/twice" || exit 1
timed bell toolchain install
timed bell check
run_project "$HOME/twice"

mkdir -p /mnt/c/shared
cp -r "$checkout/.github/wsl2-probe/twice" /mnt/c/shared/twice
run_project /mnt/c/shared/twice
run_project "$HOME/twice"

printf '\n######## CRLF\n'
cp -r /mnt/c/probe/with-crlf "$HOME/with-crlf"
cd "$HOME/with-crlf" || exit 1
file src/main.rt proofs/Lib.antt rattlebell.json
timed bell install
timed bell build
timed bell run
timed bell check

printf '\n######## The store below /mnt/c\n'
cd "$HOME/twice" || exit 1
export RATTLEBELL_HOME=/mnt/c/shared/home
timed timeout 600 bell toolchain install
timed timeout 300 bell build
timed timeout 300 bell check
