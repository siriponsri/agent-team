using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace ModelVoyage
{
    public sealed class ExternalRunResult
    {
        public bool Found;
        public string CliPath;
        public int ExitCode;
        public string Output;
    }

    /// <summary>Explicit VS Code CLI integration. It only runs when the user invokes the vscode-add action or button.</summary>
    public static class VsCodeCli
    {
        public static string Find()
        {
#if MODELVOYAGE_TEST
            // The test build never touches a real VS Code installation or user configuration.
            string fake = Environment.GetEnvironmentVariable("MODELVOYAGE_TEST_VSCODE_CLI");
            if (!string.IsNullOrEmpty(fake) && File.Exists(fake)) return Path.GetFullPath(fake);
            return null;
#else
            string path = Environment.GetEnvironmentVariable("PATH") ?? "";
            string[] names = new string[] { "code.exe", "code.cmd", "code-insiders.exe", "code-insiders.cmd" };
            string[] dirs = path.Split(';');
            for (int d = 0; d < dirs.Length; d++)
            {
                string dir = dirs[d].Trim().Trim('"');
                if (dir.Length == 0) continue;
                for (int n = 0; n < names.Length; n++)
                {
                    string candidate = FindInDir(dir, names[n]);
                    if (candidate != null) return candidate;
                }
            }
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!string.IsNullOrEmpty(local))
            {
                string p = Path.Combine(local, "Programs", "Microsoft VS Code", "bin", "code.cmd");
                if (File.Exists(p)) return p;
            }
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if (!string.IsNullOrEmpty(programFiles))
            {
                string p = Path.Combine(programFiles, "Microsoft VS Code", "bin", "code.cmd");
                if (File.Exists(p)) return p;
            }
            return null;
#endif
        }

        private static string FindInDir(string dir, string name)
        {
            try
            {
                string candidate = Path.GetFullPath(Path.Combine(dir, name));
                if (File.Exists(candidate)) return candidate;
            }
            catch (Exception) { }
            return null;
        }

        public static Dictionary<string, object> AddMcpEntry(string launcherPath)
        {
            return Json.O(
                "name", Profiles.ServerName,
                "type", "stdio",
                "command", launcherPath,
                "args", Json.A("mcp", "--stdio"));
        }

        public static ExternalRunResult AddMcp(string launcherPath)
        {
            ExternalRunResult result = new ExternalRunResult();
            string cli = Find();
            result.CliPath = cli;
            if (cli == null)
            {
                result.Found = false;
                result.ExitCode = 2;
                result.Output = "VS Code CLI (code) was not found on PATH. No client configuration was changed.";
                return result;
            }
            result.Found = true;
            string json = Json.Stringify(AddMcpEntry(launcherPath));
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.CreateNoWindow = true;
            if (cli.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                psi.FileName = cli;
                psi.Arguments = "--add-mcp " + QuoteArg(json);
            }
            else
            {
                string comspec = Environment.GetEnvironmentVariable("ComSpec");
                if (string.IsNullOrEmpty(comspec)) comspec = "cmd.exe";
                psi.FileName = comspec;
                psi.Arguments = "/d /s /c \"" + QuoteArg(cli) + " --add-mcp " + QuoteArg(json) + "\"";
            }

            StringBuilder stdout = new StringBuilder();
            StringBuilder stderr = new StringBuilder();
            try
            {
                using (Process process = new Process())
                {
                    process.StartInfo = psi;
                    process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                    {
                        if (e.Data != null && stdout.Length < 65536) stdout.AppendLine(e.Data);
                    };
                    process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                    {
                        if (e.Data != null && stderr.Length < 65536) stderr.AppendLine(e.Data);
                    };
                    process.Start();
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();
                    if (!process.WaitForExit(30000))
                    {
                        try { process.Kill(); } catch (Exception) { }
                        result.ExitCode = 124;
                        result.Output = "VS Code CLI timed out. No client configuration was changed by the installer.";
                        return result;
                    }
                    process.WaitForExit();
                    result.ExitCode = process.ExitCode;
                }
            }
            catch (Exception)
            {
                result.ExitCode = 1;
                result.Output = "Could not start the VS Code CLI. No client configuration was changed by the installer.";
                return result;
            }
            string combined = (stdout.ToString() + stderr.ToString()).Trim();
            if (combined.Length > 8192) combined = combined.Substring(0, 8192) + "\n(output truncated)";
            result.Output = combined;
            return result;
        }

        private static string QuoteArg(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }
    }
}
