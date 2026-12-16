using System;
using System.Collections.Generic;
using System.IO;

namespace ModelVoyage
{
    /// <summary>Client fragments. Shapes match clients/profiles.ts; values never contain credentials.</summary>
    public static class Profiles
    {
        public const string ServerName = "modelVoyage";

        public static Dictionary<string, object> CodingBridge()
        {
            string home = Environment.GetEnvironmentVariable("TEAM_CLIENT_DIR");
            if (string.IsNullOrEmpty(home)) home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".agent-team", "clients");
            string bridge = Path.Combine(home, "agent-team.mjs");
            if (!Path.IsPathRooted(home) || !File.Exists(bridge) || !File.Exists(Path.Combine(home, "bridge.json")) || !File.Exists(Path.Combine(home, "bridge.private")))
                throw new MvException("Coding bridge not installed. Follow clients/README.md to install it with a separate job credential; the portal status key cannot submit jobs.");
            return Json.O("displayName", "AI Operations", "command", "node", "args", Json.A(bridge, "acp"));
        }

        public static Dictionary<string, object> Build(string launcherPath)
        {
            Dictionary<string, object> t3 = Json.O(
                "command", launcherPath,
                "args", Json.A("acp"));
            Dictionary<string, object> stdioEntry = Json.O(
                "type", "stdio",
                "command", launcherPath,
                "args", Json.A("mcp", "--stdio"));
            Dictionary<string, object> vscode = Json.O(
                "servers", Json.O(ServerName, stdioEntry));
            Dictionary<string, object> vscodeAddMcp = Json.O(
                "name", ServerName,
                "type", "stdio",
                "command", launcherPath,
                "args", Json.A("mcp", "--stdio"));
            return Json.O(
                "t3", t3,
                "vscode", vscode,
                "vscodeAddMcp", vscodeAddMcp);
        }
    }
}
