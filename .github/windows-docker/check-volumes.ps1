# Holds the volumes with the toolchain to docs/building.md, whose command to remove them it runs. Called in the folder of a
# project that was built before.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

function Get-ToolchainVolumes {
  $names = @(docker volume ls --quiet --filter label=com.rattlebell.toolchain)
  if ($names.Count -gt 0) { docker volume inspect @names | Out-String | ConvertFrom-Json }
}

function Format-Volumes($Volumes) { ($Volumes | ForEach-Object { "$($_.Name) $($_.CreatedAt)" } | Sort-Object) -join "`n" }

$volumes = Get-ToolchainVolumes
Format-Volumes $volumes
if (-not $volumes) { throw 'no volume holds a toolchain' }

# The label names the folder a volume is a copy of. The build and the proof kit stand in a folder each.
foreach ($copy in $volumes | Group-Object { $_.Labels.'com.rattlebell.toolchain' }) {
  $names = @($copy.Group.Name | Sort-Object)
  if ($names.Count -ne 2 -or $names[1] -cne "$($names[0])-whole") {
    throw "$($copy.Name) has other volumes than one copy with its mark: $names"
  }
}

bell build
if ((Format-Volumes (Get-ToolchainVolumes)) -cne (Format-Volumes $volumes)) { throw 'a second bell build copied the toolchain again' }

$command = (Select-String -LiteralPath "$PSScriptRoot\..\..\docs\building.md" -Pattern '^docker volume rm ').Line
if (-not $command) { throw 'docs/building.md names no command that removes the volumes' }
Invoke-Expression $command
if (Get-ToolchainVolumes) { throw "a volume stays after: $command" }

bell build
if (-not (Get-ToolchainVolumes)) { throw 'bell build copied no toolchain after the volumes were removed' }
