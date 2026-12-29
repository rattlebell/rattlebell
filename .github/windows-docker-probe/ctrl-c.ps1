# Runs `docker run` in a console of its own, sends that console one Ctrl+C, and says what the client and the container did.
# Stdin is `closed` or `open`: behind -File, a value with a dash in front would name a parameter.
param([string] $Image, [string] $LogFolder, [ValidateSet('closed', 'open')] [string] $Stdin)

# The handler is compiled, since Windows calls it on a thread that runs no script. A null handler lifts an inherited order
# to ignore Ctrl+C, which the client would inherit in turn.
Add-Type -Namespace Probe -Name Console -MemberDefinition @'
delegate bool Handler(uint type);
[DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(Handler handler, bool add);
[DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
static readonly Handler survive = type => true;
public static void Survive() { SetConsoleCtrlHandler(null, false); SetConsoleCtrlHandler(survive, true); }
public static bool SendCtrlC() { return GenerateConsoleCtrlEvent(0, 0); }
'@
[Probe.Console]::Survive()

$program = @'
import signal, sys, time
def stop(number, frame):
    print('container got', signal.Signals(number).name, flush=True)
    sys.exit(7)
signal.signal(signal.SIGINT, stop)
signal.signal(signal.SIGTERM, stop)
print('ready', flush=True)
time.sleep(40)
print('container was never stopped', flush=True)
'@
$stdinArguments = @(if ($Stdin -eq 'open') { '--interactive' })
$arguments = @('run', '--rm', '--init', '--name', 'probe-interrupt') + $stdinArguments + @('--entrypoint', '/usr/bin/python3', $Image, '-I', '-c', "`"$program`"")
$client = Start-Process docker -ArgumentList $arguments -NoNewWindow -PassThru -RedirectStandardOutput "$LogFolder\out.txt" -RedirectStandardError "$LogFolder\err.txt"
# Without a read of its handle, a process of -PassThru keeps no exit code.
$null = $client.Handle

for ($i = 0; $i -lt 60 -and -not (Select-String -Quiet ready "$LogFolder\out.txt"); $i++) { Start-Sleep -Milliseconds 500 }

function Write-Answer([string] $Text) { Add-Content "$LogFolder\answers.txt" $Text }

Write-Answer "stdin of the container is open: $(docker inspect --format '{{.Config.OpenStdin}}' probe-interrupt)"
Write-Answer "sent Ctrl+C: $([Probe.Console]::SendCtrlC())"
$hasEnded = $client.WaitForExit(8000)
Write-Answer "client ended within 8 s: $hasEnded, exit code: $(if ($hasEnded) { $client.ExitCode })"
Write-Answer "containers left: $(docker ps --format '{{.Names}}')"
Write-Answer "docker kill --signal INT: $(docker kill --signal INT probe-interrupt 2>&1)"
$hasEnded = $client.WaitForExit(8000)
Write-Answer "client ended after the kill: $hasEnded, exit code: $(if ($hasEnded) { $client.ExitCode })"
