using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using Microsoft.Win32;

class KaiSetup
{
    const string AppName = "KAI";
    const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\KAI";

    static int Main(string[] args)
    {
        bool silent = false;
        bool uninstall = false;

        foreach (var arg in args)
        {
            string a = arg.Trim().ToLowerInvariant();
            if (a == "/s" || a == "-s" || a == "--silent" || a == "/verysilent" || a == "/quiet" || a == "/q")
                silent = true;
            else if (a == "/u" || a == "-u" || a == "--uninstall")
                uninstall = true;
        }

        string installDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            "KAI"
        );

        try
        {
            if (uninstall)
                return RunUninstall(installDir, silent);
            return RunInstall(installDir, silent);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("KAI Setup error: " + ex.Message);
            return 1;
        }
    }

    static int RunInstall(string installDir, bool silent)
    {
        string version = GetAssemblyVersion();
        string publisher = GetAssemblyPublisher();

        if (!silent)
            Console.WriteLine("Installing " + AppName + " " + version + " to " + installDir + " ...");

        Directory.CreateDirectory(installDir);

        string tempZip = Path.Combine(Path.GetTempPath(), "kai-payload-" + Guid.NewGuid().ToString("N") + ".zip");
        try
        {
            var asm = Assembly.GetExecutingAssembly();
            using (Stream resStream = asm.GetManifestResourceStream("kai-payload.zip"))
            {
                if (resStream == null)
                    throw new InvalidOperationException("Embedded payload kai-payload.zip not found.");
                using (FileStream fs = File.Create(tempZip))
                    resStream.CopyTo(fs);
            }

            // Extract over existing directory so upgrades overwrite old files cleanly
            using (ZipArchive archive = ZipFile.OpenRead(tempZip))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string destPath = Path.GetFullPath(Path.Combine(installDir, entry.FullName));
                    if (!destPath.StartsWith(Path.GetFullPath(installDir), StringComparison.OrdinalIgnoreCase))
                        continue;

                    if (string.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(destPath);
                    }
                    else
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                        entry.ExtractToFile(destPath, true);
                    }
                }
            }
        }
        finally
        {
            if (File.Exists(tempZip))
                File.Delete(tempZip);
        }

        // Copy self as uninstaller inside installDir
        string selfExe = Process.GetCurrentProcess().MainModule.FileName;
        string uninstallerExe = Path.Combine(installDir, "KAI-Uninstall.exe");
        if (!string.Equals(Path.GetFullPath(selfExe), Path.GetFullPath(uninstallerExe), StringComparison.OrdinalIgnoreCase))
        {
            File.Copy(selfExe, uninstallerExe, true);
        }

        // Run setup\install.ps1 to configure PowerShell, CMD AutoRun, PATH, and Context Menu
        string installPs1 = Path.Combine(installDir, "setup", "install.ps1");
        int psExit = RunPowerShell(installPs1, silent);
        if (psExit != 0)
            return psExit;

        // Register in Windows Add/Remove Programs (HKCU) for winget uninstall & Settings -> Apps
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallRegPath))
        {
            key.SetValue("DisplayName", AppName);
            key.SetValue("DisplayVersion", version);
            key.SetValue("Publisher", publisher);
            key.SetValue("InstallLocation", installDir);
            key.SetValue("DisplayIcon", "cmd.exe,0");
            key.SetValue("UninstallString", "\"" + uninstallerExe + "\" /U");
            key.SetValue("QuietUninstallString", "\"" + uninstallerExe + "\" /U /S");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }

        if (!silent)
        {
            Console.WriteLine();
            Console.WriteLine("KAI " + version + " installed successfully!");
            Console.WriteLine("Open a new CMD or PowerShell window and run:  KAI; --setup");
        }
        return 0;
    }

    static int RunUninstall(string installDir, bool silent)
    {
        if (!silent)
            Console.WriteLine("Uninstalling " + AppName + " ...");

        string uninstallPs1 = Path.Combine(installDir, "setup", "uninstall.ps1");
        if (File.Exists(uninstallPs1))
        {
            RunPowerShell(uninstallPs1, silent);
        }

        Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false);

        // Schedule cleanup of installDir after this process exits
        if (Directory.Exists(installDir))
        {
            var psi = new ProcessStartInfo("cmd.exe", "/c ping -n 2 127.0.0.1 >nul & rmdir /s /q \"" + installDir + "\"")
            {
                CreateNoWindow = true,
                UseShellExecute = false
            };
            Process.Start(psi);
        }

        if (!silent)
            Console.WriteLine("KAI uninstalled.");
        return 0;
    }

    static int RunPowerShell(string scriptPath, bool silent)
    {
        var psi = new ProcessStartInfo("powershell.exe",
            "-NoProfile -ExecutionPolicy Bypass -File \"" + scriptPath + "\"")
        {
            UseShellExecute = false,
            CreateNoWindow = silent,
            RedirectStandardOutput = silent,
            RedirectStandardError = silent
        };
        using (Process proc = Process.Start(psi))
        {
            proc.WaitForExit();
            return proc.ExitCode;
        }
    }

    static string GetAssemblyVersion()
    {
        var attr = (AssemblyInformationalVersionAttribute)Attribute.GetCustomAttribute(
            Assembly.GetExecutingAssembly(), typeof(AssemblyInformationalVersionAttribute));
        return attr != null ? attr.InformationalVersion : "1.0.0";
    }

    static string GetAssemblyPublisher()
    {
        var attr = (AssemblyCompanyAttribute)Attribute.GetCustomAttribute(
            Assembly.GetExecutingAssembly(), typeof(AssemblyCompanyAttribute));
        return attr != null ? attr.Company : "kubak";
    }
}
