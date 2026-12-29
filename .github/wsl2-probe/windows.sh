. "$(dirname "$0")/common.sh"

facts
printf '\n######## The bell of Windows on the PATH, before an install\n'
command -v bell bell.exe bell.cmd
timed bell --version
timed sh "$checkout/apps/cli/install.sh"
hash -r
command -v bell
printf '\n######## A new login shell after the install\n'
bash --login -c 'command -v bell; bell --version'
bash --login -i -c 'command -v bell; bell --version'

export PATH="$HOME/.local/bin:$PATH"
mkdir -p /mnt/c/shared
cp -r "$checkout/.github/wsl2-probe/twice" /mnt/c/shared/twice
cd /mnt/c/shared/twice || exit 1
printf '\n######## Links below /mnt/c\n'
timed bell add bell_example_shout
ls -la . .rattlebell .rattlebell/crates
timed bell build
timed bell run
timed bell install
chmod 600 rattlebell.json
stat --format '%a %n' rattlebell.json
