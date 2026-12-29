# Holds each argument a person types behind `bell run` to what the program gets, from each shell of Windows. Called in the
# folder of a project that prints each of its arguments as <argument> on a line: its program with no parameter, as
# arguments.rt does, or its script by the name of the script.
param([string] $Called = '--')

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

function Assert-Printed([string[]] $Printed, [string[]] $Arguments) {
  $expected = ($Arguments | ForEach-Object { "<$_>" }) -join "`n"
  $text = $Printed -join "`n"
  $text
  if ($text -cne $expected) { throw "Expected:`n$expected" }
}

# PowerShell takes a bare -- for its own, so it stands in quotes. As an argument, it arrives like any other.
'== PowerShell 7'
$arguments = '--', 'a^b', 'a b', "it's", 'say "hi"', '*', '%PATH%', '', 'C:\new folder\'
Assert-Printed (bell run $Called @arguments) $arguments

# Windows PowerShell refuses the launcher of npm by default, so bell.mjs starts without it. It changes an empty argument and
# one with a double quote before any program gets them, so none stands here.
'== Windows PowerShell'
$command = @"
& node `$env:BELL_PATH run '$Called' '--' 'a b' 'it''s' '*' '%PATH%' 'C:\new\'
"@
Assert-Printed (powershell -NoProfile -Command $command) '--', 'a b', "it's", '*', '%PATH%', 'C:\new\'

# Through the launcher of npm. A ^ in double quotes arrives there, as docs/install-the-cli.md promises.
'== cmd'
$callPath = "$env:RUNNER_TEMP\call.cmd"
Set-Content -LiteralPath $callPath -Value "@bell run $Called -- `"a b`" `"it's`" `"*`" `"a^b`""
Assert-Printed (& $callPath) '--', 'a b', "it's", '*', 'a^b'
