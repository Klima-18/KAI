param(
    [string]$Version = "1.0.0",
    [string]$Publisher = "Klima-18",
    [string]$GitHubRepo = "Klima-18/KAI"
)

$ErrorActionPreference = "Stop"

$KaiRoot = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $KaiRoot "dist"
$StageDir = Join-Path $DistDir "stage"
$PayloadZip = Join-Path $DistDir "kai-payload.zip"
$InstallerExe = Join-Path $DistDir "KAI-Setup-$Version.exe"
$ManifestDir = Join-Path $PSScriptRoot "manifests"
$PackageId = "$Publisher.KAI"

$CscPath = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$CompressionRef = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\System.IO.Compression.FileSystem.dll"
$CompressionCoreRef = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\System.IO.Compression.dll"

if (-not (Test-Path $CscPath)) {
    throw "Could not find .NET Framework C# compiler at $CscPath"
}

Write-Host "Building $PackageId v$Version ..." -ForegroundColor Cyan

# 1. Stage KAI runtime files
if (Test-Path $StageDir) { Remove-Item $StageDir -Recurse -Force }
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

foreach ($item in @("package.json", "kai.mjs", "README.md", "lib", "bin", "setup")) {
    $src = Join-Path $KaiRoot $item
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination $StageDir -Recurse -Force
    }
}

# 2. Create embedded payload zip
if (Test-Path $PayloadZip) { Remove-Item $PayloadZip -Force }
Compress-Archive -Path "$StageDir\*" -DestinationPath $PayloadZip -CompressionLevel Optimal
Remove-Item $StageDir -Recurse -Force
Write-Host "  [OK] Packed payload: $PayloadZip" -ForegroundColor Green

# 3. Compile native KAI-Setup-<Version>.exe with embedded payload
$AsmInfoPath = Join-Path $DistDir "AssemblyInfo.cs"
@"
using System.Reflection;
[assembly: AssemblyTitle("KAI Setup")]
[assembly: AssemblyCompany("$Publisher")]
[assembly: AssemblyProduct("KAI")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
"@ | Set-Content -Path $AsmInfoPath -Encoding UTF8

$SetupCs = Join-Path $PSScriptRoot "installer\KaiSetup.cs"
& $CscPath /nologo /target:exe /optimize+ /out:"$InstallerExe" `
    /reference:"$CompressionRef" `
    /reference:"$CompressionCoreRef" `
    /resource:"$PayloadZip,kai-payload.zip" `
    "$SetupCs" "$AsmInfoPath"

if ($LASTEXITCODE -ne 0) {
    throw "csc.exe failed with exit code $LASTEXITCODE"
}
Remove-Item $AsmInfoPath -Force
Remove-Item $PayloadZip -Force
Write-Host "  [OK] Built installer: $InstallerExe" -ForegroundColor Green

# 4. Compute SHA256
$Sha256 = (Get-FileHash -Path $InstallerExe -Algorithm SHA256).Hash.ToUpperInvariant()
Write-Host "  [OK] SHA256: $Sha256" -ForegroundColor Green

# 5. Generate WinGet 1.9.0 multi-file manifests
if (Test-Path $ManifestDir) { Remove-Item $ManifestDir -Recurse -Force }
New-Item -ItemType Directory -Path $ManifestDir -Force | Out-Null

$ReleaseUrl = "https://github.com/$GitHubRepo/releases/download/v$Version/KAI-Setup-$Version.exe"
$RepoUrl = "https://github.com/$GitHubRepo"

# Version manifest
@"
# yaml-language-server: `$schema=https://aka.ms/winget-manifest.version.1.9.0.schema.json

PackageIdentifier: $PackageId
PackageVersion: $Version
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.9.0
"@ | Set-Content -Path (Join-Path $ManifestDir "$PackageId.yaml") -Encoding UTF8

# Installer manifest
@"
# yaml-language-server: `$schema=https://aka.ms/winget-manifest.installer.1.9.0.schema.json

PackageIdentifier: $PackageId
PackageVersion: $Version
InstallerType: exe
Scope: user
InstallModes:
  - interactive
  - silent
InstallerSwitches:
  Silent: /S
  SilentWithProgress: /S
UpgradeBehavior: install
Dependencies:
  PackageDependencies:
    - PackageIdentifier: OpenJS.NodeJS.LTS
AppsAndFeaturesEntries:
  - DisplayName: KAI
    Publisher: $Publisher
    DisplayVersion: $Version
    InstallerType: exe
Installers:
  - Architecture: x64
    InstallerUrl: $ReleaseUrl
    InstallerSha256: $Sha256
ManifestType: installer
ManifestVersion: 1.9.0
"@ | Set-Content -Path (Join-Path $ManifestDir "$PackageId.installer.yaml") -Encoding UTF8

# DefaultLocale manifest
@"
# yaml-language-server: `$schema=https://aka.ms/winget-manifest.defaultLocale.1.9.0.schema.json

PackageIdentifier: $PackageId
PackageVersion: $Version
PackageLocale: en-US
Publisher: $Publisher
PublisherUrl: $RepoUrl
PackageName: KAI
PackageUrl: $RepoUrl
License: MIT
ShortDescription: Terminal AI assistant for Windows CMD and PowerShell with live system tools and Explorer context menu.
Description: >-
  KAI brings an AI assistant directly into Windows CMD and PowerShell via "KAI; <prompt>",
  supporting Google Gemini, OpenAI-compatible APIs, and local Ollama models. Includes live
  system-reading tools and a Windows Explorer "Ask KAI" right-click context menu.
Moniker: kai
Tags:
  - ai
  - cli
  - gemini
  - ollama
  - terminal
  - assistant
ManifestType: defaultLocale
ManifestVersion: 1.9.0
"@ | Set-Content -Path (Join-Path $ManifestDir "$PackageId.locale.en-US.yaml") -Encoding UTF8

Write-Host "  [OK] Generated WinGet manifests in: $ManifestDir" -ForegroundColor Green

# 6. Validate manifests with winget
Write-Host "`nValidating manifests with winget..." -ForegroundColor Cyan
& winget validate --manifest "$ManifestDir"
if ($LASTEXITCODE -ne 0) {
    throw "winget validate failed!"
}

Write-Host "`nDone! Ready to release:" -ForegroundColor Green
Write-Host "  Installer: $InstallerExe" -ForegroundColor Yellow
Write-Host "  Manifests: $ManifestDir" -ForegroundColor Yellow
Write-Host "  After publishing to winget-pkgs, install on any new Windows PC with:" -ForegroundColor Cyan
Write-Host "    winget install $PackageId" -ForegroundColor White
