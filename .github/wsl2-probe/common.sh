# Sourced by each part of the probe with the folder of the checkout as $1.
checkout="$1"
export RATTLEBELL_UPDATE_NOTICE=off

# Prints how a command ended and how long it took, and goes on after a failure.
timed() {
  printf '\n=== %s\n' "$*"
  started="$(date +%s.%N)"
  "$@"
  status=$?
  ended="$(date +%s.%N)"
  awk -v a="$started" -v b="$ended" -v s="$status" -v c="$*" 'BEGIN { printf "TIME %.1f s, exit %s: %s\n", b - a, s, c }'
}

# The peak of the memory in use while a command runs, above what was in use before.
peaked() {
  printf '\n=== %s\n' "$*"
  python3 - "$@" <<'EOF'
import subprocess, sys, threading, time

def available():
    with open('/proc/meminfo') as file:
        values = dict(line.split(':') for line in file)
    return int(values['MemAvailable'].split()[0]) - (int(values['SwapTotal'].split()[0]) - int(values['SwapFree'].split()[0]))

base = available()
peak = 0
ended = False

def watch():
    global peak
    while not ended:
        peak = max(peak, base - available())
        time.sleep(0.05)

thread = threading.Thread(target=watch)
thread.start()
started = time.monotonic()
status = subprocess.run(sys.argv[1:]).returncode
seconds = time.monotonic() - started
ended = True
thread.join()
print(f'TIME {seconds:.1f} s, exit {status}, peak {peak // 1024} MiB: {" ".join(sys.argv[1:])}')
EOF
}

facts() {
  uname -a
  cat /proc/version
  ls /proc/sys/fs/binfmt_misc
  echo "WSL_DISTRO_NAME=${WSL_DISTRO_NAME:-} WSL_INTEROP=${WSL_INTEROP:-}"
  systemd-detect-virt
  grep --max-count=1 'model name' /proc/cpuinfo
  grep --max-count=1 --only-matching --word-regexp avx2 /proc/cpuinfo
  nproc
  free -m
  cat /proc/sys/vm/overcommit_memory
  ulimit -a | grep -i -E 'virtual|locked|open files'
  cat /etc/os-release | head -3
  python3 --version
  command -v curl tar git docker node
  mount | grep -E '^[A-Z]:|/mnt/'
  cat /proc/self/mountinfo | grep /mnt/
  stat --file-system --format '%T %t' /mnt/c "$HOME"
  echo "PATH=$PATH"
  cat /etc/wsl.conf
  id
}
