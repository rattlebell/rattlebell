. "$(dirname "$0")/common.sh"

facts
timed sh "$checkout/apps/cli/install.sh"
export PATH="$HOME/.local/bin:$PATH"
cp -r "$checkout/.github/wsl2-probe/twice" "$HOME/twice"
cd "$HOME/twice" || exit 1
timed bell toolchain install
peaked bell build
peaked bell build --release
peaked bell check
peaked bell check

printf '\n######## A larger package\n'
mkdir "$HOME/larger" && cd "$HOME/larger" || exit 1
curl --fail --silent --show-error --location "$(bell info @rattlebell/argon2 --json 2>/dev/null | grep --only-matching 'https://[^"]*tgz' | tail -1)" --output package.tgz
bell info @rattlebell/argon2
bell init 2>&1 | tail -5
bell add @rattlebell/argon2 2>&1 | tail -5
peaked bell check
dmesg 2>/dev/null | grep -i -E 'oom|killed' | tail
