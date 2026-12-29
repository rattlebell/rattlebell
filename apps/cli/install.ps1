# Installs bell, the command line of rattlebell, for the current user on Windows, in Windows PowerShell or PowerShell 7:
#
#   irm https://rattlebell.com/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://rattlebell.com/install.ps1))) 0.5.0
#
# It takes the npm package rattlebell and a Node.js of its own, so the machine needs neither npm nor Node.js. Both go to
# cli in $env:RATTLEBELL_HOME, by default ~\.rattlebell, and the commands bell.exe, b.exe, and rattlebell.exe to
# $env:RATTLEBELL_BIN_DIR, by default ~\.local\bin. It needs no administrator and edits no PATH. A second run updates
# bell.

# One block, so a download of this script that breaks off runs nothing, and nothing of it stays in the session.
& {
  param([string] $RequestedVersion)

  Set-StrictMode -Version Latest
  $ErrorActionPreference = 'Stop'
  $PSNativeCommandUseErrorActionPreference = $false

  $npmPackageUrl = 'https://registry.npmjs.org/rattlebell'
  $npmInstallCommand = 'npm install --global rattlebell'

  # The Node.js .tool-versions pins, with its line of https://nodejs.org/dist/v<version>/SHASUMS256.txt.
  $nodeVersion = '24.21.0'
  $nodeChecksum = '158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541  node-v24.21.0-win-x64.zip'

  $commandNames = 'bell', 'b', 'rattlebell'
  $launcherProductName = 'rattlebell launcher'

  # C# 5, the newest the compiler of .NET Framework reads. The launcher hands on its raw command line, since an argument
  # that is split and joined again may change.
  $launcherTemplate = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

[assembly: AssemblyProduct("{PRODUCT_NAME}")]
[assembly: AssemblyDescription("{SOURCE_HASH}")]

static class Launcher
{
  const string CurrentFilePath = @"{CURRENT_FILE_PATH}";

  static string[] ReadProgramPaths()
  {
    string folderPath = Path.GetDirectoryName(CurrentFilePath);

    // Shared for deletion too, so a running update can replace the file.
    FileShare share = FileShare.ReadWrite | FileShare.Delete;

    using (FileStream stream = new FileStream(CurrentFilePath, FileMode.Open, FileAccess.Read, share))
    using (StreamReader reader = new StreamReader(stream))
    {
      return new string[] { Path.Combine(folderPath, reader.ReadLine()), Path.Combine(folderPath, reader.ReadLine()) };
    }
  }

  static string ReadArgumentsText(string commandLine)
  {
    bool isQuoted = false;
    int end = 0;

    while (end < commandLine.Length && (isQuoted || !char.IsWhiteSpace(commandLine[end])))
    {
      if (commandLine[end] == '"') { isQuoted = !isQuoted; }
      end++;
    }

    return commandLine.Substring(end);
  }

  static int Main()
  {
    // The console gives Ctrl+C to bell as well, which decides how it ends.
    Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };

    try
    {
      string calledAs = Path.GetFileNameWithoutExtension(Assembly.GetExecutingAssembly().Location);
      Environment.SetEnvironmentVariable("RATTLEBELL_CALLED_AS", calledAs);

      string[] programPaths = ReadProgramPaths();
      string argumentsText = "\"" + programPaths[1] + "\"" + ReadArgumentsText(Environment.CommandLine);
      ProcessStartInfo start = new ProcessStartInfo(programPaths[0], argumentsText);
      start.UseShellExecute = false;

      using (Process child = Process.Start(start))
      {
        child.WaitForExit();
        return child.ExitCode;
      }
    }
    catch (Exception e)
    {
      Console.Error.WriteLine("bell does not start: " + e.Message);
      Console.Error.WriteLine("Install it again in PowerShell: irm https://rattlebell.com/install.ps1 | iex");
      return 1;
    }
  }
}
'@

  # Beside their parameters, the functions read the programs, folders, and names that the steps below them set first.

  function Write-Line([string] $Text) {
    Write-Information -MessageData $Text -InformationAction Continue
  }

  # Throws, since exit would close the shell of the user.
  function Exit-Install([string] $Message) {
    throw "rattlebell install: $Message"
  }

  function Assert-Program([string] $Path) {
    if (-not [IO.File]::Exists($Path)) {
      Exit-Install "It needs $Path, which this machine lacks. With a Node.js of your own, run: $npmInstallCommand"
    }
  }

  # Into the current folder, by a name alone: curl.exe may not read a path with letters outside the code page.
  function Save-Download([string] $Url, [string] $FileName) {
    & $curl --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' `
      --output $FileName $Url

    if ($LASTEXITCODE -ne 0) {
      Exit-Install "The download of $Url failed."
    }
  }

  function Get-Sha256Text([byte[]] $Bytes) {
    $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($Bytes)

    return [BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
  }

  # A version goes into a URL and a folder name.
  function Assert-Version([string] $Version) {
    if ($Version -cnotmatch '^[0-9][0-9A-Za-z.-]*\z') {
      Exit-Install "`"$Version`" is no version such as 0.5.0."
    }
  }

  function Assert-Platform {
    if ($env:OS -ne 'Windows_NT') {
      Exit-Install 'It installs on Windows only. On macOS or Linux, run: curl -fsSL https://rattlebell.com/install | sh'
    }

    # A 32-bit PowerShell names its own architecture first, and the one of the machine here.
    $processor = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }

    if ($processor -ne 'AMD64') {
      Exit-Install "It has no Node.js for Windows on $processor. With a Node.js of your own, run: $npmInstallCommand"
    }
  }

  # A relative path counts from the folder of the shell, which is not the current folder of its process.
  function Resolve-FolderPath([string] $Path) {
    $shellFolder = (Get-Location -PSProvider FileSystem).ProviderPath

    return [IO.Path]::GetFullPath([IO.Path]::Combine($shellFolder, $Path))
  }

  # A program that a policy of the system blocks throws in place of an exit code.
  function Test-ProgramStart([string] $Path, [string[]] $Arguments) {
    $updateNotice = $env:RATTLEBELL_UPDATE_NOTICE
    $env:RATTLEBELL_UPDATE_NOTICE = 'off'

    try {
      & $Path $Arguments | Out-Null

      return $LASTEXITCODE -eq 0
    }
    catch {
      Write-Line $_.Exception.Message

      return $false
    }
    finally {
      $env:RATTLEBELL_UPDATE_NOTICE = $updateNotice
    }
  }

  # A virus scanner may hold a file that was just unpacked or run, and Windows then refuses to move its folder.
  function Move-FolderIntoPlace([string] $Source, [string] $Target) {
    for ($attempt = 1; ; $attempt++) {
      try {
        [IO.Directory]::Move($Source, $Target)

        return
      }
      catch {
        if ($attempt -eq 20) {
          throw
        }

        Start-Sleep -Milliseconds 500
      }
    }
  }

  function Install-Node {
    if ([IO.Directory]::Exists($nodeFolder)) {
      return
    }

    $expectedHash, $archiveName = $nodeChecksum -split '  '

    Write-Line "Downloading Node.js $nodeVersion, about 38 MB, for bell alone."
    Save-Download "https://nodejs.org/dist/v$nodeVersion/$archiveName" 'node.zip'

    if ((Get-Sha256Text ([IO.File]::ReadAllBytes("$stagingFolder/node.zip"))) -cne $expectedHash) {
      Exit-Install 'The archive of Node.js does not have the SHA-256 this script pins. It was not installed.'
    }

    [void] [IO.Directory]::CreateDirectory("$stagingFolder/node")
    & $tar -xf node.zip -C node --strip-components=1 "$nodeName/node.exe" "$nodeName/LICENSE"

    if ($LASTEXITCODE -ne 0) {
      Exit-Install 'The archive of Node.js could not be unpacked; the line above says why.'
    }

    if (-not (Test-ProgramStart ([IO.Path]::Combine($stagingFolder, 'node', 'node.exe')) '--version')) {
      Exit-Install 'Node.js does not start on this machine; the line above says why.'
    }

    Move-FolderIntoPlace "$stagingFolder/node" $nodeFolder
  }

  function Install-BellPackage([string] $Version, [string] $Integrity) {
    if ([IO.Directory]::Exists($packageFolder)) {
      return
    }

    Write-Line "Downloading bell $Version."
    Save-Download "$npmPackageUrl/-/rattlebell-$Version.tgz" 'package.tgz'
    $hash = [Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes("$stagingFolder/package.tgz"))

    if ("sha512-$([Convert]::ToBase64String($hash))" -cne $Integrity) {
      Exit-Install "The tarball of bell $Version does not match the integrity npm records for it. It was not installed."
    }

    [void] [IO.Directory]::CreateDirectory("$stagingFolder/package")
    & $tar -xzf package.tgz -C package --strip-components=1

    if ($LASTEXITCODE -ne 0) {
      Exit-Install "The tarball of bell $Version could not be unpacked; the line above says why."
    }

    Move-FolderIntoPlace "$stagingFolder/package" $packageFolder
  }

  function Get-CommandPath([string] $Name) {
    return [IO.Path]::Combine($binFolder, "$Name.exe")
  }

  # Before anything is downloaded: a file of another install, such as one of npm, is never replaced.
  function Assert-CommandPath {
    foreach ($name in $commandNames) {
      $path = Get-CommandPath $name

      if (-not (Test-Path -LiteralPath $path)) {
        continue
      }

      $isLauncher = [IO.File]::Exists($path) -and
        [Diagnostics.FileVersionInfo]::GetVersionInfo($path).ProductName -ceq $launcherProductName

      if (-not $isLauncher) {
        Exit-Install "$path exists and is not of this script. Remove it, or set RATTLEBELL_BIN_DIR to another folder."
      }
    }
  }

  # The one file that says which Node.js and which bell the three commands run, so they change together.
  function Switch-CurrentVersion {
    $nodePath = [IO.Path]::Combine($nodeFolder, 'node.exe')
    $bundlePath = [IO.Path]::Combine($packageFolder, 'dist', 'bell.mjs')

    if (-not (Test-ProgramStart $nodePath $bundlePath, '--version')) {
      Exit-Install "bell $version does not start."
    }

    $lines = [IO.Path]::Combine($nodeName, 'node.exe'), [IO.Path]::Combine($packageName, 'dist', 'bell.mjs')
    [IO.File]::WriteAllLines("$stagingFolder/current.txt", [string[]] $lines)

    if ([IO.File]::Exists($currentFilePath)) {
      [IO.File]::Replace("$stagingFolder/current.txt", $currentFilePath, [NullString]::Value)
    }
    else {
      [IO.File]::Move("$stagingFolder/current.txt", $currentFilePath)
    }
  }

  function Install-Launcher {
    # The hash covers the path of current.txt, so a launcher of another RATTLEBELL_HOME counts as changed.
    $namedTemplate = $launcherTemplate.Replace('{PRODUCT_NAME}', $launcherProductName)
    $source = $namedTemplate.Replace('{CURRENT_FILE_PATH}', $currentFilePath)
    $sourceHash = Get-Sha256Text ([Text.Encoding]::UTF8.GetBytes($source))

    $outdatedPaths = @(
      foreach ($name in $commandNames) {
        $path = Get-CommandPath $name
        # Windows shows the AssemblyDescription of a program, which holds the hash, as its Comments.
        $isCurrent = [IO.File]::Exists($path) -and
          [Diagnostics.FileVersionInfo]::GetVersionInfo($path).Comments -ceq $sourceHash

        if (-not $isCurrent) {
          $path
        }
      }
    )

    if ($outdatedPaths.Count -eq 0) {
      return
    }

    [IO.File]::WriteAllText("$stagingFolder/launcher.cs", $source.Replace('{SOURCE_HASH}', $sourceHash))
    $compilerOutput = & $csc '/nologo' '/codepage:65001' '/out:launcher.exe' 'launcher.cs'

    if ($LASTEXITCODE -ne 0) {
      Exit-Install "The commands could not be compiled: $($compilerOutput -join ' ')"
    }

    if (-not (Test-ProgramStart ([IO.Path]::Combine($stagingFolder, 'launcher.exe')) '--version')) {
      Write-Line 'A system that blocks unsigned programs blocks the commands this script compiles.'
      Exit-Install "bell.exe does not start on this machine. With a Node.js of your own, run: $npmInstallCommand"
    }

    foreach ($path in $outdatedPaths) {
      $leftoverPath = [IO.Path]::Combine($binFolder, $launcherLeftoverPrefix + [Guid]::NewGuid().ToString('N'))
      [IO.File]::Copy("$stagingFolder/launcher.exe", "$leftoverPath.new")

      # Windows replaces no running program, but renames one.
      if ([IO.File]::Exists($path)) {
        [IO.File]::Move($path, "$leftoverPath.old")
      }

      [IO.File]::Move("$leftoverPath.new", $path)
    }
  }

  # Renamed aside first, which Windows refuses for a folder in use: a running bell keeps it whole until the next run.
  function Clear-OtherVersion {
    foreach ($folder in [IO.Directory]::GetDirectories($cliFolder)) {
      $name = [IO.Path]::GetFileName($folder)

      if ($name -eq $nodeName -or $name -eq $packageName) {
        continue
      }

      try {
        if ($name -like 'node-v*' -or $name -like 'rattlebell-*') {
          $asideFolder = [IO.Path]::Combine($cliFolder, $folderLeftoverPrefix + [Guid]::NewGuid().ToString('N'))
          [IO.Directory]::Move($folder, $asideFolder)
          Remove-Item -LiteralPath $asideFolder -Recurse -Force
        }
        elseif ($name.StartsWith($folderLeftoverPrefix)) {
          Remove-Item -LiteralPath $folder -Recurse -Force
        }
        # A run that was stopped leaves its folder; a younger one may belong to a run that still works.
        elseif ($name.StartsWith($stagingPrefix) -and
          [IO.Directory]::GetLastWriteTimeUtc($folder) -lt [DateTime]::UtcNow.AddDays(-1)) {
          Remove-Item -LiteralPath $folder -Recurse -Force
        }
      }
      catch {
        Write-Verbose "$folder stays until the next run: $($_.Exception.Message)"
      }
    }

    foreach ($file in [IO.Directory]::GetFiles($binFolder, "$launcherLeftoverPrefix*")) {
      try {
        [IO.File]::Delete($file)
      }
      catch {
        Write-Verbose "$file stays until the next run: $($_.Exception.Message)"
      }
    }
  }

  function Write-InstallReport {
    $commandPath = Get-CommandPath 'bell'
    Write-Line "Installed bell $version as $commandPath."
    $found = Get-Command bell -CommandType Application, ExternalScript -ErrorAction Ignore | Select-Object -First 1

    # The PATH may spell the folder in another way, such as with a doubled backslash.
    if ($null -ne $found -and [IO.Path]::GetFullPath($found.Source) -eq $commandPath) {
      return
    }

    $pathFolders = $env:Path -split ';' | ForEach-Object { $_.Trim('"').Replace('/', '\').TrimEnd('\') }

    if ($pathFolders -notcontains $binFolder.TrimEnd('\')) {
      $quotedFolder = [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($binFolder)
      Write-Line "$binFolder is not in your PATH. Add it to Path, a variable of your user, in the dialog this opens:"
      Write-Line '  rundll32 sysdm.cpl,EditEnvironmentVariables'
      Write-Line 'For this session alone, run:'
      Write-Line "  `$env:Path = '$quotedFolder;' + `$env:Path"
    }

    if ($null -ne $found) {
      Write-Line "Your PATH finds another bell first: $($found.Source)"
    }
  }

  if (-not $RequestedVersion) {
    $RequestedVersion = 'latest'
  }

  if ($RequestedVersion -cne 'latest') {
    Assert-Version $RequestedVersion
  }

  Assert-Platform

  # Windows shows a 32-bit PowerShell the 32-bit programs under the name System32.
  $systemFolder = if ($env:PROCESSOR_ARCHITEW6432) { 'Sysnative' } else { 'System32' }
  $curl = [IO.Path]::Combine($env:SystemRoot, $systemFolder, 'curl.exe')
  $tar = [IO.Path]::Combine($env:SystemRoot, $systemFolder, 'tar.exe')
  $csc = [IO.Path]::Combine($env:SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')

  foreach ($program in $curl, $tar, $csc) {
    Assert-Program $program
  }

  $homeSetting = if ($env:RATTLEBELL_HOME) { $env:RATTLEBELL_HOME } else { "$env:USERPROFILE/.rattlebell" }
  $binSetting = if ($env:RATTLEBELL_BIN_DIR) { $env:RATTLEBELL_BIN_DIR } else { "$env:USERPROFILE/.local/bin" }
  $cliFolder = [IO.Path]::Combine((Resolve-FolderPath $homeSetting), 'cli')
  $binFolder = Resolve-FolderPath $binSetting
  $currentFilePath = [IO.Path]::Combine($cliFolder, 'current.txt')
  $stagingPrefix = '.staging.'
  $folderLeftoverPrefix = '.removed.'
  $launcherLeftoverPrefix = '.rattlebell-launcher.'
  [void] [IO.Directory]::CreateDirectory($cliFolder)
  [void] [IO.Directory]::CreateDirectory($binFolder)
  Assert-CommandPath

  $nodeName = "node-v$nodeVersion-win-x64"
  $nodeFolder = [IO.Path]::Combine($cliFolder, $nodeName)

  # On the volume of the install, so each part moves into place whole.
  $stagingFolder = [IO.Path]::Combine($cliFolder, $stagingPrefix + [Guid]::NewGuid().ToString('N'))
  [void] [IO.Directory]::CreateDirectory($stagingFolder)
  Push-Location -LiteralPath $stagingFolder

  try {
    Install-Node

    Save-Download "$npmPackageUrl/$RequestedVersion" 'manifest.json'
    $manifest = ConvertFrom-Json ([IO.File]::ReadAllText("$stagingFolder/manifest.json"))
    $version = [string] $manifest.version
    Assert-Version $version
    $packageName = "rattlebell-$version"
    $packageFolder = [IO.Path]::Combine($cliFolder, $packageName)
    Install-BellPackage $version ([string] $manifest.dist.integrity)

    Switch-CurrentVersion
    Install-Launcher
  }
  finally {
    Pop-Location
    Remove-Item -LiteralPath $stagingFolder -Recurse -Force -ErrorAction Ignore
  }

  Clear-OtherVersion
  Write-InstallReport
} @args
