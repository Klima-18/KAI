$ErrorActionPreference = "Stop"

$KaiRoot = Split-Path -Parent $PSScriptRoot
$KaiScript = Join-Path $KaiRoot "kai.mjs"
$KaiBin = Join-Path $KaiRoot "bin"
$CmdAutoRunScript = Join-Path $PSScriptRoot "cmd-autorun.cmd"

Write-Host "Installing KAI CLI from $KaiRoot ..." -ForegroundColor Cyan

# 1. Ensure ExecutionPolicy allows loading the PowerShell profile
$currentPolicy = Get-ExecutionPolicy -Scope CurrentUser
if ($currentPolicy -eq "Undefined" -or $currentPolicy -eq "Restricted") {
    try {
        Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction SilentlyContinue
    } catch {
        # Succeeds even when Process scope is Bypass and warns about override
    }
    Write-Host "  [OK] Set CurrentUser ExecutionPolicy to RemoteSigned" -ForegroundColor Green
}

# 2. Configure PowerShell Profile(s)
$profileBlock = @"
# >>> KAI CLI >>>
function global:kai {
    [CmdletBinding()]
    param(
        [Parameter(ValueFromPipeline = `$true)]
        `$InputObject,
        [Parameter(ValueFromRemainingArguments = `$true)]
        `$RemainingArgs
    )
    begin { `$piped = @() }
    process { if (`$null -ne `$InputObject) { `$piped += `$InputObject } }
    end {
        if (`$piped.Count -gt 0) {
            (`$piped | Out-String) | & node "$KaiScript" @RemainingArgs
        } else {
            & node "$KaiScript" @RemainingArgs
        }
    }
}
if (`$Host.Name -eq 'ConsoleHost' -and (Get-Module PSReadLine)) {
    Set-PSReadLineKeyHandler -Key Enter -ScriptBlock {
        param(`$key, `$arg)
        `$line = `$null
        `$cursor = `$null
        [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]`$line, [ref]`$cursor)
        if (`$line -match '^\s*KAI;\s*(.*)$') {
            `$rest = `$Matches[1]
            `$escaped = `$rest -replace "'", "''"
            [Microsoft.PowerShell.PSConsoleReadLine]::Replace(0, `$line.Length, "kai --line '`$escaped'")
        } elseif (`$line -match '^(.*?)\|\s*KAI;\s*(.*)$') {
            `$left = `$Matches[1]
            `$rest = `$Matches[2]
            `$escaped = `$rest -replace "'", "''"
            [Microsoft.PowerShell.PSConsoleReadLine]::Replace(0, `$line.Length, "`$left| kai --line '`$escaped'")
        }
        [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
    }
}
# <<< KAI CLI <<<
"@

$profilesToUpdate = @($PROFILE)
$pwsh7Profile = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "PowerShell\Microsoft.PowerShell_profile.ps1"
if ((Test-Path (Split-Path -Parent $pwsh7Profile)) -and ($pwsh7Profile -ne $PROFILE)) {
    $profilesToUpdate += $pwsh7Profile
}

foreach ($prof in $profilesToUpdate) {
    $profDir = Split-Path -Parent $prof
    if (-not (Test-Path $profDir)) {
        New-Item -ItemType Directory -Path $profDir -Force | Out-Null
    }
    $content = if (Test-Path $prof) { Get-Content -Path $prof -Raw } else { "" }
    if ($null -eq $content) { $content = "" }

    $pattern = '(?s)# >>> KAI CLI >>>.*?# <<< KAI CLI <<<'
    if ($content -match $pattern) {
        $content = [regex]::Replace($content, $pattern, { param($m) $profileBlock })
    } else {
        if ($content.Length -gt 0 -and -not $content.EndsWith("`n")) {
            $content += "`r`n"
        }
        $content += "`r`n$profileBlock`r`n"
    }
    Set-Content -Path $prof -Value $content -Encoding UTF8
    Write-Host "  [OK] Updated PowerShell profile: $prof" -ForegroundColor Green
}

# 3. Configure CMD AutoRun so "KAI; prompt" works in every new Command Prompt
$cmdAutoRunContent = @"
@echo off
doskey KAI;=node "$KaiScript" `$*
"@
Set-Content -Path $CmdAutoRunScript -Value $cmdAutoRunContent -Encoding ASCII

$regPath = "HKCU:\Software\Microsoft\Command Processor"
if (-not (Test-Path $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
}
$existingAutoRun = (Get-ItemProperty -Path $regPath -Name AutoRun -ErrorAction SilentlyContinue).AutoRun
$kaiCall = "call `"$CmdAutoRunScript`""

if ([string]::IsNullOrWhiteSpace($existingAutoRun)) {
    $newAutoRun = $kaiCall
} elseif ($existingAutoRun -like "*$CmdAutoRunScript*") {
    $newAutoRun = $existingAutoRun
} else {
    $newAutoRun = "$existingAutoRun & $kaiCall"
}
Set-ItemProperty -Path $regPath -Name AutoRun -Value $newAutoRun
Write-Host "  [OK] Configured CMD AutoRun: $newAutoRun" -ForegroundColor Green

# 4. Add KAI\bin to User PATH (so `kai` also works from scripts/Run/etc.)
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$pathParts = if ($userPath) { $userPath -split ";" | Where-Object { $_ -ne "" } } else { @() }
if ($pathParts -notcontains $KaiBin) {
    $newPath = ($pathParts + $KaiBin) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "  [OK] Added $KaiBin to User PATH" -ForegroundColor Green
} else {
    Write-Host "  [OK] $KaiBin already in User PATH" -ForegroundColor Green
}

# 5. Register "Ask KAI" in Windows Explorer context menu (Files, Folders, Folder Background)
# Use .NET Registry API so the literal "*" key is never treated as a wildcard and quotes are preserved verbatim
$AskKaiCmd = Join-Path $KaiBin "ask-kai.cmd"
$contextMenuTargets = @(
    @{ SubKey = "Software\Classes\*\shell\AskKAI"; Arg = "%1" },
    @{ SubKey = "Software\Classes\Directory\shell\AskKAI"; Arg = "%1" },
    @{ SubKey = "Software\Classes\Directory\Background\shell\AskKAI"; Arg = "%V" }
)

foreach ($entry in $contextMenuTargets) {
    $cmdValue = "cmd.exe /k `"`"$AskKaiCmd`" `"$($entry.Arg)`"`""
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($entry.SubKey)
    $key.SetValue("", "Ask KAI")
    $key.SetValue("Icon", "cmd.exe,0")
    $key.Close()

    $cmdKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("$($entry.SubKey)\command")
    $cmdKey.SetValue("", $cmdValue)
    $cmdKey.Close()
}
Write-Host "  [OK] Registered 'Ask KAI' in Windows Explorer context menu (files, folders, background)" -ForegroundColor Green

Write-Host "`nKAI CLI installed! Open a new CMD or PowerShell window and run:" -ForegroundColor Cyan
Write-Host "  KAI; --setup" -ForegroundColor Yellow
Write-Host "  KAI; give me my ip" -ForegroundColor Yellow
