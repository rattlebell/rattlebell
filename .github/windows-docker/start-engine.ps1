# Starts a Linux engine of Docker in WSL2 and points the docker client of the later steps at it, through
# translate-mounts.mjs. The drives are mounted with the options Docker Desktop takes.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:WSL_UTF8 = '1'

$rootfsPath = "$env:RUNNER_TEMP\rootfs.tar.gz"
curl.exe -fsSL -o $rootfsPath https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz
if ((Get-FileHash -LiteralPath $rootfsPath).Hash -ne 'b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53') {
  throw 'Alpine serves another rootfs than the pinned one'
}

wsl --version
wsl --import engine C:\wsl-engine $rootfsPath --version 2
wsl -d engine -- apk add --no-cache docker-engine

$engineScript = @(
  'mkdir -p /host/c /host/d'
  'mount -t drvfs C: /host/c -o metadata,uid=0,gid=0'
  'mount -t drvfs D: /host/d -o metadata,uid=0,gid=0'
  'exec dockerd -H tcp://0.0.0.0:2375 --tls=false > /var/log/dockerd.log 2>&1'
) -join '; '
Start-Process -WindowStyle Hidden wsl -ArgumentList '-d', 'engine', '--', 'sh', '-c', "`"$engineScript`""

# Not at 127.0.0.1: the relay of WSL loses the output of a container once the client closes its side of the connection.
# `hostname -i` answers a loopback address.
$engineAddress = [regex]::Match("$(wsl -d engine -- ip -4 addr show eth0)", 'inet ([0-9.]+)').Groups[1].Value
Start-Process -WindowStyle Hidden node -ArgumentList "`"$PSScriptRoot\translate-mounts.mjs`"", '2376', "${engineAddress}:2375", '/host'

$env:DOCKER_HOST = 'tcp://127.0.0.1:2376'
Add-Content -Path $env:GITHUB_ENV -Value "DOCKER_HOST=$env:DOCKER_HOST"

$PSNativeCommandUseErrorActionPreference = $false
for ($i = 0; $i -lt 60; $i++) {
  if ((docker version --format '{{.Server.Os}}' 2>$null) -eq 'linux') { break }
  Start-Sleep -Seconds 1
}
$PSNativeCommandUseErrorActionPreference = $true
docker version
