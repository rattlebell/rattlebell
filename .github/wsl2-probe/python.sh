. "$(dirname "$0")/common.sh"

facts
timed sh "$checkout/apps/cli/install.sh"
export PATH="$HOME/.local/bin:$PATH"
cp -r "$checkout/.github/wsl2-probe/twice" "$HOME/twice"
cd "$HOME/twice" || exit 1
timed bell install
timed bell build
timed bell check
apt-cache policy python3.11 python3.12 | head
