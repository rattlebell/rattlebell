# Asks the program of a `bell run` at the address bell prints, and holds bell to end with the program, which ends after one
# answer. Called in the folder of a project whose program is answering.rt.
$ErrorActionPreference = 'Stop'

$outPath = "$env:RUNNER_TEMP\port-out.txt"
$errPath = "$env:RUNNER_TEMP\port-err.txt"
$bell = Start-Process node -ArgumentList "`"$env:BELL_PATH`"", 'run' -NoNewWindow -PassThru `
  -RedirectStandardOutput $outPath -RedirectStandardError $errPath
# Without a read of its handle, a process of -PassThru keeps no exit code.
$null = $bell.Handle

try {
  for ($i = 0; $i -lt 240 -and -not $bell.HasExited; $i++) {
    $line = Select-String -LiteralPath $outPath, $errPath -Pattern 'listens on (http://127\.0\.0\.1:\d+)'
    if ($line) { break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $line) { throw 'bell printed no address of the program' }

  $answer = Invoke-RestMethod -Uri $line.Matches[0].Groups[1].Value -TimeoutSec 30
  if ($answer -cne 'answered') { throw "the program answered: $answer" }

  if (-not $bell.WaitForExit(30000)) { throw 'bell goes on 30 s after the program ended' }
  if ($bell.ExitCode -ne 0) { throw "bell ended with $($bell.ExitCode)" }
}
finally {
  Get-Content -LiteralPath $outPath, $errPath
  if (-not $bell.HasExited) { $bell.Kill($true) }
}
