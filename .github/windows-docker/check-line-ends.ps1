# Holds bell to what docs/building.md says of the line ends of Windows, and its way back to LF. Called in the folder of a
# project outside of any repository.
$ErrorActionPreference = 'Stop'

function Set-WindowsLineEnds([string] $Filter) {
  foreach ($file in Get-ChildItem -Path src, proofs -Recurse -File -Filter $Filter) {
    $text = (Get-Content -Raw -LiteralPath $file.FullName) -replace "\r?\n", "`r`n"
    Set-Content -NoNewline -LiteralPath $file.FullName -Value $text
  }
}

$PSNativeCommandUseErrorActionPreference = $true
Set-WindowsLineEnds '*.rt'
bell build

$PSNativeCommandUseErrorActionPreference = $false
Set-WindowsLineEnds '*.antt'
$answer = bell check | Out-String
$answer
if ($LASTEXITCODE -ne 2 -or $answer -notmatch 'use LF line endings') {
  throw "bell check ended with $LASTEXITCODE and did not ask for LF in the .antt file"
}

$PSNativeCommandUseErrorActionPreference = $true
git config --global user.name tester
git config --global user.email tester@example.com
git init --quiet
Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath .gitattributes
git add .
git commit --quiet --message 'With the line ends of Windows'
Set-Content -LiteralPath .gitattributes -Value '* text=auto eol=lf'
git add .gitattributes
git add --renormalize .
git commit --quiet --message 'With LF'
Remove-Item -Path proofs\*.antt
git checkout -- '*.antt'
bell check
