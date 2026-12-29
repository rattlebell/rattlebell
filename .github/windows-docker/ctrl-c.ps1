# Sends one Ctrl+C to a `bell run` whose program waits, and ends with 1 where bell goes on or its container stays. Windows
# sends a Ctrl+C to every process of a console, so this script needs a console of its own. Called in the folder of a project
# whose program is waiting.rt.
param([string] $LogFolder)

$ErrorActionPreference = 'Stop'

# The handler is compiled, since Windows calls it on a thread that runs no script. A null handler lifts an inherited order
# to ignore Ctrl+C, which bell would inherit in turn.
Add-Type -Namespace WindowsDocker -Name Console -MemberDefinition @'
delegate bool Handler(uint type);
[DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(Handler handler, bool add);
[DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
static readonly Handler survive = type => true;
public static void Survive() { SetConsoleCtrlHandler(null, false); SetConsoleCtrlHandler(survive, true); }
public static bool SendCtrlC() { return GenerateConsoleCtrlEvent(0, 0); }
'@
[WindowsDocker.Console]::Survive()

# Nobody sees this console, so what it says goes to a file.
function Write-Answer([string] $Text) { Add-Content -LiteralPath "$LogFolder\answers.txt" -Value $Text }

try {
  # Without the launcher of npm for cmd, which asks whether to end the batch job.
  $bell = Start-Process node -ArgumentList "`"$env:BELL_PATH`"", 'run' -NoNewWindow -PassThru `
    -RedirectStandardOutput "$LogFolder\out.txt" -RedirectStandardError "$LogFolder\err.txt"
  # Without a read of its handle, a process of -PassThru keeps no exit code.
  $null = $bell.Handle

  for ($i = 0; $i -lt 240 -and -not (Select-String -Quiet ready "$LogFolder\out.txt"); $i++) { Start-Sleep -Milliseconds 500 }
  if (-not (docker ps --quiet)) { throw 'no container runs the program' }

  Write-Answer "sent Ctrl+C: $([WindowsDocker.Console]::SendCtrlC())"
  if (-not $bell.WaitForExit(30000)) { throw 'bell goes on 30 s after the Ctrl+C' }
  Write-Answer "bell ended with $($bell.ExitCode)"

  $containers = docker ps --all --quiet
  if ($containers) { throw "the container stays: $containers" }
}
catch {
  Write-Answer "FAILED: $_"
  ${bell}?.Kill($true)
  exit 1
}
