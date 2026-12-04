# Publishing KAI to WinGet

Once published to `microsoft/winget-pkgs`, anyone can install KAI (including Node.js LTS, PowerShell `KAI;`, CMD `KAI;`, and the "Ask KAI" Explorer context menu) on a brand new Windows PC with a single command:

```text
winget install <YourGitHubUsername>.KAI
```

## Step 1: Build the Installer & Manifests

Run the build script with your GitHub username and repo:

```powershell
powershell -ExecutionPolicy Bypass -File .\winget\build-release.ps1 `
    -Version "1.0.0" `
    -Publisher "<YourGitHubUsername>" `
    -GitHubRepo "<YourGitHubUsername>/KAI"
```

This creates:
- `dist\KAI-Setup-1.0.0.exe` (self-contained native Windows installer + uninstaller)
- `winget\manifests\*.yaml` (validated against WinGet 1.9.0 schema via `winget validate`)

## Step 2: Upload the Release on GitHub

1. Push this repo to `https://github.com/<YourGitHubUsername>/KAI`.
2. Create a GitHub Release tagged **`v1.0.0`**.
3. Attach `dist\KAI-Setup-1.0.0.exe` as a release asset.

## Step 3: Submit to `microsoft/winget-pkgs`

Either use Microsoft's `wingetcreate` tool:

```powershell
winget install Microsoft.WingetCreate
wingetcreate submit .\winget\manifests
```

Or fork `https://github.com/microsoft/winget-pkgs` and copy the 3 files from `winget\manifests\` into:

```text
manifests/<first-letter-lowercase>/<YourGitHubUsername>/KAI/1.0.0/
```

Once merged, `winget install <YourGitHubUsername>.KAI` works globally on any Windows 10/11 machine!

## Local Testing (Before Publishing)

You can also run the built installer directly on any machine:

```powershell
.\dist\KAI-Setup-1.0.0.exe /S
```

And uninstall cleanly via Windows **Settings → Apps → KAI** or:

```powershell
"$env:LOCALAPPDATA\Programs\KAI\KAI-Uninstall.exe" /U /S
```
