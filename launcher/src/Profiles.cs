using System;
using System.Collections.Generic;

namespace ModelVoyage
{
    /// <summary>Client fragments. Shapes match clients/profiles.ts; values never contain credentials.</summary>
    public static class Profiles
    {
        public const string ServerName = "modelVoyage";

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
