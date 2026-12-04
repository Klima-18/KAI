$ErrorActionPreference = "Stop"

$KaiRoot = Split-Path -Parent $PSScriptRoot
$KaiBin = Join-Path $KaiRoot "bin"
$CmdAutoRunScript = Join-Path $PSScriptRoot "cmd-autorun.cmd"

Write-Host "Uninstalling KAI CLI global hooks..." -ForegroundColor Cyan

# 1. Remove from PowerShell Profile(s)
$profilesToCheck = @(
    $PROFILE,
    (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "PowerShell\Microsoft.PowerShell_profile.ps1")
) | Select-Object -Unique

foreach ($prof in $profilesToCheck) {
    if (Test-Path $prof) {
        $content = Get-Content -Path $prof -Raw
        $pattern = '(?s)\r?\n?# >>> KAI CLI >>>.*?# <<< KAI CLI <<<\r?\n?'
        if ($content -match $pattern) {
            $updated = [regex]::Replace($content, $pattern, "`r`n").Trim()
            Set-Content -Path $prof -Value $updated -Encoding UTF8
            Write-Host "  [OK] Removed KAI block from $prof" -ForegroundColor Green
        }
    }
}

# 2. Remove from CMD AutoRun
$regPath = "HKCU:\Software\Microsoft\Command Processor"
$existingAutoRun = (Get-ItemProperty -Path $regPath -Name AutoRun -ErrorAction SilentlyContinue).AutoRun
if ($existingAutoRun -and $existingAutoRun -like "*$CmdAutoRunScript*") {
    $escaped = [regex]::Escape("call `"$CmdAutoRunScript`"")
    $cleaned = ($existingAutoRun -replace "\s*&\s*$escaped", "" -replace "$escaped\s*&\s*", "" -replace "$escaped", "").Trim()
    if ([string]::IsNullOrWhiteSpace($cleaned)) {
        Remove-ItemProperty -Path $regPath -Name AutoRun -ErrorAction SilentlyContinue
    } else {
        Set-ItemProperty -Path $regPath -Name AutoRun -Value $cleaned
    }
    Write-Host "  [OK] Removed KAI from CMD AutoRun" -ForegroundColor Green
}

# 3. Remove KAI\bin from User PATH
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath) {
    $filtered = ($userPath -split ";" | Where-Object { $_ -ne "" -and $_ -ne $KaiBin }) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $filtered, "User")
    Write-Host "  [OK] Removed $KaiBin from User PATH" -ForegroundColor Green
}

# 4. Remove "Ask KAI" from Windows Explorer context menu
$contextMenuKeys = @(
    "HKCU\Software\Classes\*\shell\AskKAI",
    "HKCU\Software\Classes\Directory\shell\AskKAI",
    "HKCU\Software\Classes\Directory\Background\shell\AskKAI"
)
foreach ($key in $contextMenuKeys) {
    & reg.exe delete $key /f 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "  [OK] Removed context menu entry: $key" -ForegroundColor Green
    }
}

Write-Host "`nDone. Your config in ~/.kai was preserved." -ForegroundColor Cyan
