using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

internal static class WindowsInstaller
{
    private const string Product = "Nexus Bot";
    private const string Launcher = "Iniciar Bots.cmd";
    private static readonly string DefaultFolder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "NexusBot");

    [STAThread]
    public static int Main(string[] args)
    {
        bool quiet = args.Length == 3 && args[0] == "--quiet" && args[1] == "--install-dir";
        try
        {
            if (!quiet && args.Length != 0)
                throw new ArgumentException("Usage: NexusBot-Setup.exe [--quiet --install-dir <folder>]");
            string target = Path.GetFullPath(quiet ? args[2] : DefaultFolder);
            if (!quiet && MessageBox.Show(
                "Install Nexus Bot for your Windows account in this folder?\n\n" + target,
                Product + " Setup", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK)
                return 0;

            using (var mutex = new Mutex(false, @"Local\NexusBotSetup"))
            {
                bool acquired;
                try { acquired = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new IOException("Another Nexus Bot installation is already running.");
                try { Install(target); }
                finally { mutex.ReleaseMutex(); }
            }
            if (quiet) return 0;

            string shortcutStatus;
            try
            {
                CreateShortcut(target);
                shortcutStatus = "Nexus Bot is available in the Start menu.";
            }
            catch (Exception)
            {
                shortcutStatus = "Could not create a Start menu shortcut. You can open " + Launcher + " in the installation folder.";
            }
            if (MessageBox.Show(
                shortcutStatus + "\n\nTo run the bot, you need XMage Nexus, Node.js 24+, Python 3.10+ with Tcl/Tk, and JDK 17+.\n\nOpen Nexus Bot now?",
                Product + " Setup", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                Process.Start(new ProcessStartInfo(Path.Combine(target, Launcher))
                    { WorkingDirectory = target, UseShellExecute = true });
            return 0;
        }
        catch (Exception error)
        {
            if (quiet) Console.Error.WriteLine(error.Message);
            else MessageBox.Show(error.Message, Product + " Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void Install(string target)
    {
        Directory.CreateDirectory(target);
        string staging = Path.Combine(target, ".setup-" + Guid.NewGuid().ToString("N"));
        string payload = Path.Combine(staging, "files");
        string backup = Path.Combine(staging, "backup");
        Directory.CreateDirectory(staging);
        var installed = new List<KeyValuePair<string, string>>();
        bool keepBackup = false;
        try
        {
            string zip = Path.Combine(staging, "payload.zip");
            using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("NexusBot.Windows.zip"))
            using (FileStream file = File.Create(zip))
            {
                if (resource == null) throw new IOException("The installer payload is missing.");
                resource.CopyTo(file);
            }
            ZipFile.ExtractToDirectory(zip, payload);
            if (!File.Exists(Path.Combine(payload, Launcher))) throw new IOException("The launcher is missing from the installer.");
            foreach (string source in Directory.EnumerateFiles(payload, "*", SearchOption.AllDirectories))
            {
                string relative = source.Substring(payload.Length + 1);
                string destination = Path.Combine(target, relative);
                if (relative.StartsWith(@"nexus-bot\decks\", StringComparison.OrdinalIgnoreCase) && File.Exists(destination))
                    continue;
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                string previous = null;
                if (File.Exists(destination))
                {
                    previous = Path.Combine(backup, relative);
                    Directory.CreateDirectory(Path.GetDirectoryName(previous));
                    File.Replace(source, destination, previous);
                }
                else File.Move(source, destination);
                installed.Add(new KeyValuePair<string, string>(destination, previous));
            }
        }
        catch (Exception error)
        {
            for (int index = installed.Count - 1; index >= 0; index--)
            {
                var file = installed[index];
                try
                {
                    if (file.Value == null) File.Delete(file.Key);
                    else File.Replace(file.Value, file.Key, null);
                }
                catch (IOException) { keepBackup = true; }
                catch (UnauthorizedAccessException) { keepBackup = true; }
            }
            if (keepBackup)
                throw new IOException(error.Message + "\n\nSome previous files could not be restored automatically. Backups are in " + backup, error);
            throw;
        }
        finally
        {
            if (!keepBackup)
            {
                try { Directory.Delete(staging, true); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }

    private static void CreateShortcut(string target)
    {
        var shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Product + ".lnk");
        dynamic shortcut = ((dynamic)shell).CreateShortcut(path);
        shortcut.TargetPath = Path.Combine(target, Launcher);
        shortcut.WorkingDirectory = target;
        shortcut.Description = "Open Nexus Bot for Commander";
        shortcut.Save();
    }
}
