using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace ModelVoyage
{
    /// <summary>Local MCP stdio server exposing only two read-only tools: team_status and modelvoyage.</summary>
    public static class McpServer
    {
        private const int MaxLineBytes = 1024 * 1024;
        private const string DefaultProtocolVersion = "2025-06-18";
        private static readonly Regex VersionPattern = new Regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}$", RegexOptions.CultureInvariant);

        public static int Run()
        {
            Stream input = Console.OpenStandardInput();
            Stream output = Console.OpenStandardOutput();
            LineReader reader = new LineReader(input, MaxLineBytes);
            JsonRpcWriter writer = new JsonRpcWriter(output);
            return Rpc.RunLoop(reader, writer, Handle);
        }

        private static object Handle(RpcRequest req, JsonRpcWriter writer)
        {
            switch (req.Method)
            {
                case "initialize":
                    return Initialize(req);
                case "ping":
                    return new Dictionary<string, object>();
                case "tools/list":
                    return ToolsList();
                case "tools/call":
                    return ToolsCall(req);
                default:
                    if (!req.HasId) return null;
                    throw new RpcErrorException(Rpc.MethodNotFound, "Method not found.");
            }
        }

        private static object Initialize(RpcRequest req)
        {
            string version = Json.GetString(req.Params, "protocolVersion");
            if (version == null || !VersionPattern.IsMatch(version)) version = DefaultProtocolVersion;
            return Json.O(
                "protocolVersion", version,
                "capabilities", Json.O("tools", Json.O("listChanged", false)),
                "serverInfo", Json.O("name", "modelvoyage", "version", Store.LauncherVersion),
                "instructions", "Read-only AI Operations status for this Windows user. These tools cannot run coding tasks, edit files, submit jobs or access models.");
        }

        private static object ToolsList()
        {
            Dictionary<string, object> emptySchema = Json.O("type", "object", "properties", new Dictionary<string, object>(), "additionalProperties", false);
            return Json.O("tools", Json.A(
                Json.O(
                    "name", "team_status",
                    "description", "Read-only account status from GET /api/v1/me: email, role, status, access window and daily quota.",
                    "inputSchema", emptySchema),
                Json.O(
                    "name", "modelvoyage",
                    "description", "Read-only AI Operations fleet status from GET /api/v1/voyage: registered servers, latest telemetry samples and model aliases.",
                    "inputSchema", emptySchema)
            ));
        }

        private static object ToolsCall(RpcRequest req)
        {
            string name = Json.GetString(req.Params, "name");
            if (name == null) throw new RpcErrorException(Rpc.InvalidParams, "Tool name is required.");
            if (name != "team_status" && name != "modelvoyage")
                throw new RpcErrorException(Rpc.InvalidParams, "Unknown tool.");
            object arguments;
            if (req.Params.TryGetValue("arguments", out arguments) && arguments != null)
            {
                Dictionary<string, object> args = arguments as Dictionary<string, object>;
                if (args == null || args.Count != 0)
                    throw new RpcErrorException(Rpc.InvalidParams, "This tool takes no arguments.");
            }
            try
            {
                Store store = new Store();
                ApiResult result = name == "team_status" ? ApiClient.GetMe(store) : ApiClient.GetVoyage(store);
                return ToolResult(result.RawJson, false);
            }
            catch (MvException ex)
            {
                return ToolResult(ex.Message, true);
            }
        }

        private static object ToolResult(string text, bool isError)
        {
            return Json.O(
                "content", Json.A(Json.O("type", "text", "text", text)),
                "isError", isError);
        }
    }
}
