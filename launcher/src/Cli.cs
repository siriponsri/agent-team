using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace ModelVoyage
{
    public static class Cli
    {
        public static int Run(string[] args, int start)
        {
            string command = args.Length > start ? args[start].ToLowerInvariant() : "setup";
            try
            {
                switch (command)
                {
                    case "setup":
                    case "install":
                        return Setup();
                    case "status":
                        return Status();
                    case "test":
                        return Test();
                    case "profiles":
                        return ShowProfiles();
                    case "coding-profile":
                        return CodingProfile();
                    case "vscode-add":
                        return VsCodeAdd();
                    case "remove":
                    case "uninstall":
                        return Remove();
                    case "help":
                    case "--help":
                    case "-h":
                        PrintHelp();
                        return 0;
                    default:
                        Console.Error.WriteLine("Unknown command: " + command);
                        PrintHelp();
                        return 2;
                }
            }
            catch (MvException ex)
            {
                Console.Error.WriteLine("Error: " + ex.Message);
                return 1;
            }
        }

        public static void PrintHelp()
        {
            Console.WriteLine("Agent Team Launcher " + Store.LauncherVersion);
            Console.WriteLine("Read-only portal status for T3 Code and VS Code. No coding agent or model access.");
            Console.WriteLine();
            Console.WriteLine("Usage:");
            Console.WriteLine("  install.exe                 Open the Windows setup window");
            Console.WriteLine("  install.exe --cli           Interactive command-line setup");
            Console.WriteLine("  install.exe --cli setup     Same as --cli");
            Console.WriteLine("  install.exe --cli status    Show saved configuration state");
            Console.WriteLine("  install.exe --cli test      Check the saved connection (uses the daily quota)");
            Console.WriteLine("  install.exe --cli profiles  Print T3 Code and VS Code values as JSON");
            Console.WriteLine("  install.exe --cli coding-profile  Show the separately installed coding bridge");
            Console.WriteLine("  install.exe --cli vscode-add  Explicitly run VS Code CLI --add-mcp");
            Console.WriteLine("  install.exe --cli remove    Remove saved settings and the DPAPI-protected key");
            Console.WriteLine("  install.exe --version");
            Console.WriteLine();
            Console.WriteLine("Local adapters (used by clients, not usually run by hand):");
            Console.WriteLine("  install.exe acp             Local ACP v1 stdio agent for T3 Code");
            Console.WriteLine("  install.exe mcp --stdio     Local MCP stdio server for VS Code");
            Console.WriteLine();
            Console.WriteLine("The API key is entered only at a masked prompt and never accepted as a command argument.");
        }

        private static int Setup()
        {
            Store store = new Store();
            LauncherConfig existing = null;
            try { existing = store.LoadConfig(); }
            catch (MvException) { existing = null; }

            Console.WriteLine("Agent Team Launcher setup");
            Console.WriteLine("Read-only status. No coding agent, job submission or model access.");
            Console.WriteLine();

            string origin = null;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                string prompt = existing != null
                    ? "Portal origin [" + existing.Origin + "]: "
                    : "Portal origin (https://...): ";
                string raw = ReadVisible(prompt).Trim();
                if (raw.Length == 0 && existing != null) raw = existing.Origin;
                try
                {
                    origin = OriginPolicy.Normalize(raw);
                    break;
                }
                catch (MvException ex)
                {
                    Console.Error.WriteLine("Error: " + ex.Message);
                }
            }
            if (origin == null) throw new MvException("Portal origin was not accepted.");

            bool canKeepSavedKey = store.SecretExists;
            string key = null;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                string prompt = canKeepSavedKey ? "Personal API key [keep saved key]: " : "Personal API key (mv_...): ";
                string raw = ReadSecret(prompt);
                if (raw.Trim().Length == 0 && canKeepSavedKey)
                {
                    try
                    {
                        key = store.ReadSecret();
                        break;
                    }
                    catch (MvException ex)
                    {
                        Console.Error.WriteLine("Error: " + ex.Message);
                        canKeepSavedKey = false;
                        continue;
                    }
                }
                try
                {
                    key = ApiKeyPolicy.NormalizeAndValidate(raw);
                    break;
                }
                catch (MvException ex)
                {
                    Console.Error.WriteLine("Error: " + ex.Message);
                }
            }
            if (key == null) throw new MvException("Personal API key was not accepted.");

            Console.WriteLine("Testing portal connection...");
            ApiResult me;
            try
            {
                me = ApiClient.GetMe(origin, key);
            }
            catch (MvException ex)
            {
                Console.Error.WriteLine("Connection failed: " + ex.Message);
                Console.Error.WriteLine("Nothing was saved.");
                return 1;
            }
            Console.WriteLine("Connection OK.");
            Console.Write(StatusText.AccountSummary(me.Data));

            store.SaveInstallation(origin, key);
            Dictionary<string, object> profiles = Profiles.Build(store.LauncherPath);
            Console.WriteLine();
            Console.WriteLine("Installed for this Windows user.");
            Console.WriteLine("Launcher: " + store.LauncherPath);
            Console.WriteLine("Settings: " + store.ConfigPath);
            Console.WriteLine("API key: stored with Windows DPAPI (CurrentUser).");
            Console.WriteLine();
            Console.WriteLine("T3 Code read-only status ACP command values:");
            Console.WriteLine("  Executable: " + store.LauncherPath);
            Console.WriteLine("  Argument: acp");
            Console.WriteLine();
            Console.WriteLine("VS Code MCP entry (servers.modelVoyage):");
            Console.WriteLine(Json.Pretty(profiles["vscode"]));
            Console.WriteLine();
            Console.WriteLine();
            Console.WriteLine("No client configuration was edited. Use --cli vscode-add or copy values with --cli profiles.");
            return 0;
        }

        private static int CodingProfile()
        {
            Console.WriteLine(Json.Pretty(Profiles.CodingBridge()));
            Console.WriteLine("Requires Node on PATH. Verify the bridge against the intended service before use.");
            return 0;
        }

        private static int Status()
        {
            Store store = new Store();
            LauncherConfig cfg = store.LoadConfig();
            if (cfg == null)
            {
                Console.WriteLine("Not installed for this Windows user.");
                Console.WriteLine("Data folder: " + store.Home);
                return 1;
            }
            Console.WriteLine("Origin: " + cfg.Origin);
            Console.WriteLine("Data folder: " + store.Home);
            Console.WriteLine("Config: " + (store.ConfigExists ? "present" : "missing"));
            Console.WriteLine("Launcher: " + store.LauncherPath + (File.Exists(store.LauncherPath) ? " (present)" : " (missing)"));
            try
            {
                store.ReadSecret();
                Console.WriteLine("API key: stored with Windows DPAPI (CurrentUser), readable by this user");
                return 0;
            }
            catch (MvException ex)
            {
                Console.WriteLine("API key: " + ex.Message);
                return 1;
            }
        }

        private static int Test()
        {
            Store store = new Store();
            LauncherConfig cfg = store.LoadConfig();
            if (cfg == null) throw new MvException("Agent Team Launcher is not configured for this Windows user. Run install.exe --cli first.");
            ApiResult me;
            ApiResult voyage;
            try
            {
                me = ApiClient.GetMe(store);
                voyage = ApiClient.GetVoyage(store);
            }
            catch (MvException ex)
            {
                Console.Error.WriteLine("Connection failed: " + ex.Message);
                return 1;
            }
            Console.WriteLine("Connection OK.");
            Console.Write(StatusText.AccountSummary(me.Data));
            string fleet = StatusText.FormatFleet(voyage.Data);
            int newline = fleet.IndexOf('\n');
            Console.WriteLine(newline > 0 ? fleet.Substring(0, newline) : fleet.TrimEnd());
            return 0;
        }

        private static int ShowProfiles()
        {
            Store store = new Store();
            LauncherConfig cfg = store.LoadConfig();
            if (cfg == null) throw new MvException("Agent Team Launcher is not configured for this Windows user. Run install.exe first.");
            Console.WriteLine(Json.Pretty(Profiles.Build(store.LauncherPath)));
            return 0;
        }

        private static int VsCodeAdd()
        {
            Store store = new Store();
            LauncherConfig cfg = store.LoadConfig();
            if (cfg == null) throw new MvException("Agent Team Launcher is not configured for this Windows user. Run install.exe first.");
            ExternalRunResult result = VsCodeCli.AddMcp(store.LauncherPath);
            if (!string.IsNullOrEmpty(result.Output)) Console.WriteLine(result.Output);
            if (!result.Found)
            {
                Dictionary<string, object> profiles = Profiles.Build(store.LauncherPath);
                Console.WriteLine("Manual VS Code MCP entry (servers.modelVoyage):");
                Console.WriteLine(Json.Pretty(profiles["vscode"]));
                Console.WriteLine("Nothing was changed.");
                return 2;
            }
            if (result.ExitCode == 0)
            {
                Console.WriteLine("VS Code CLI accepted the modelVoyage MCP entry. Restart VS Code to load it.");
                return 0;
            }
            Console.WriteLine("VS Code CLI exited with code " + result.ExitCode + ".");
            Console.WriteLine("The entry may not have been added. You can copy it manually:");
            Console.WriteLine(Json.Pretty(Profiles.Build(store.LauncherPath)["vscode"]));
            return 1;
        }

        private static int Remove()
        {
            Store store = new Store();
            bool launcherRemoved;
            bool removed = store.RemoveInstallation(out launcherRemoved);
            if (!removed)
            {
                Console.Error.WriteLine("Error: Could not remove all saved files from " + store.Home);
                return 1;
            }
            Console.WriteLine("Removed saved settings and the DPAPI-protected API key.");
            Console.WriteLine(launcherRemoved
                ? "Removed the installed launcher: " + store.LauncherPath
                : "Installed launcher retained or in use: " + store.LauncherPath);
            Console.WriteLine("Client entries are not edited automatically. Remove modelVoyage from T3 Code and VS Code manually.");
            return 0;
        }

        private static string ReadVisible(string prompt)
        {
            Console.Write(prompt);
            string line = Console.ReadLine();
            if (line == null) throw new MvException("Input ended before setup completed.");
            return line;
        }

        private static string ReadSecret(string prompt)
        {
            Console.Write(prompt);
            if (Console.IsInputRedirected)
            {
                string line = Console.ReadLine();
                if (line == null) throw new MvException("Input ended before setup completed.");
                Console.WriteLine();
                return line;
            }
            StringBuilder sb = new StringBuilder();
            try
            {
                while (true)
                {
                    ConsoleKeyInfo key = Console.ReadKey(true);
                    if (key.Key == ConsoleKey.Enter)
                    {
                        Console.WriteLine();
                        break;
                    }
                    if (key.Key == ConsoleKey.Backspace)
                    {
                        if (sb.Length > 0)
                        {
                            sb.Length--;
                            Console.Write("\b \b");
                        }
                        continue;
                    }
                    if (key.KeyChar >= ' ' && key.KeyChar != '\u007f')
                    {
                        if (sb.Length < 512)
                        {
                            sb.Append(key.KeyChar);
                            Console.Write('*');
                        }
                    }
                }
            }
            catch (InvalidOperationException)
            {
                string line = Console.ReadLine();
                if (line == null) throw new MvException("Input ended before setup completed.");
                Console.WriteLine();
                return line;
            }
            return sb.ToString();
        }
    }
}
