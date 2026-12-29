# Runs `docker run` in a console of its own, sends that console one Ctrl+C, and says what the client and the container did.
param([string] $Image, [string] $LogFolder, [string] $StdinOption)

Add-Type -Namespace Probe -Name Console -MemberDefinition @'
public delegate bool Handler(uint type);
[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(Handler handler, bool add);
[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
'@
$ignore = [Probe.Console+Handler] { param($type) $true }
[Probe.Console]::SetConsoleCtrlHandler($ignore, $true) | Out-Null

$program = @'
import signal, sys, time
def stop(number, frame):
    print('container got', signal.Signals(number).name, flush=True)
    sys.exit(7)
signal.signal(signal.SIGINT, stop)
signal.signal(signal.SIGTERM, stop)
print('ready', flush=True)
time.sleep(20)
print('container was never stopped', flush=True)
'@
$arguments = @('run', '--rm', '--init', '--name', 'probe-interrupt') + @($StdinOption | Where-Object { $_ }) +
  @('--entrypoint', '/usr/bin/python3', $Image, '-I', '-c', ('"' + $program.Replace('"', '\"') + '"'))
$client = Start-Process docker -ArgumentList $arguments -NoNewWindow -PassThru `
  -RedirectStandardOutput "$LogFolder\out.txt" -RedirectStandardError "$LogFolder\err.txt"
$null = $client.Handle

for ($i = 0; $i -lt 60 -and -not (Select-String -Quiet ready "$LogFolder\out.txt"); $i++) { Start-Sleep -Milliseconds 500 }

"sent: $([Probe.Console]::GenerateConsoleCtrlEvent(0, 0))" | Out-File "$LogFolder\sent.txt"
$ended = $client.WaitForExit(8000)
"client ended within 8 s: $ended, exit code: $(if ($ended) { $client.ExitCode })" | Out-File -Append "$LogFolder\sent.txt"
"containers: $(docker ps --format '{{.Names}}')" | Out-File -Append "$LogFolder\sent.txt"
"kill --signal INT: $(docker kill --signal INT probe-interrupt 2>&1)" | Out-File -Append "$LogFolder\sent.txt"
$ended = $client.WaitForExit(8000)
"client ended after it: $ended, exit code: $(if ($ended) { $client.ExitCode })" | Out-File -Append "$LogFolder\sent.txt"
