using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace ModelVoyage
{
    /// <summary>Local ACP v1 stdio agent. It only reports read-only status and never acts as a coding agent.</summary>
    public static class AcpAgent
    {
        private const int MaxLineBytes = 1024 * 1024;
        private const string SessionTitle = "AI Operations read-only status";
        private static readonly Dictionary<string, AcpSession> Sessions = new Dictionary<string, AcpSession>(StringComparer.Ordinal);
        // Thai status phrases, escaped so the source stays ASCII.
        private static readonly string[] StatusPhrases = new string[]
        {
            "/status", "status", "team status", "team_status", "modelvoyage", "/modelvoyage",
            "modelvoyage status", "/modelvoyage status", "model voyage",
            "\u0e2a\u0e16\u0e32\u0e19\u0e30",
            "\u0e15\u0e23\u0e27\u0e08\u0e2a\u0e2d\u0e1a\u0e2a\u0e16\u0e32\u0e19\u0e30"
        };
        private const string HelpText = "I can only report read-only AI Operations status. Send /status to read your account and fleet status.\n\n" + StatusText.ReadOnlyNote;
        private const string StatusUnavailablePrefix = "AI Operations status unavailable: ";

        private sealed class AcpSession
        {
            public string Id;
            public string Cwd;
            public DateTime UpdatedAtUtc;
        }

        public static int Run()
        {
            Sessions.Clear();
            Stream input = Console.OpenStandardInput();
            Stream output = Console.OpenStandardOutput();
            LineReader reader = new LineReader(input, MaxLineBytes);
            JsonRpcWriter writer = new JsonRpcWriter(output);
            try
            {
                return Rpc.RunLoop(reader, writer, Handle);
            }
            finally
            {
                Sessions.Clear();
            }
        }

        private static object Handle(RpcRequest req, JsonRpcWriter writer)
        {
            switch (req.Method)
            {
                case "initialize":
                    return Initialize();
                case "session/new":
                    return NewSession(req);
                case "session/list":
                    return ListSessions(req);
                case "session/prompt":
                    return Prompt(req, writer);
                case "session/cancel":
                    return null;
                default:
                    if (!req.HasId) return null;
                    throw new RpcErrorException(Rpc.MethodNotFound, "Method not found.");
            }
        }

        private static object Initialize()
        {
            return Json.O(
                "protocolVersion", 1L,
                "agentInfo", Json.O("name", "modelvoyage", "version", Store.LauncherVersion),
                "agentCapabilities", Json.O(
                    "loadSession", false,
                    "promptCapabilities", Json.O("image", false, "audio", false, "embeddedContext", false),
                    "sessionCapabilities", Json.O("list", new Dictionary<string, object>())),
                "authMethods", new List<object>());
        }

        private static object NewSession(RpcRequest req)
        {
            string cwd = Json.GetString(req.Params, "cwd");
            if (string.IsNullOrEmpty(cwd)) throw new RpcErrorException(Rpc.InvalidParams, "cwd is required.");
            if (!Path.IsPathRooted(cwd)) throw new RpcErrorException(Rpc.InvalidParams, "cwd must be an absolute path.");
            AcpSession session = new AcpSession();
            session.Id = Guid.NewGuid().ToString("D");
            session.Cwd = cwd;
            session.UpdatedAtUtc = DateTime.UtcNow;
            Sessions[session.Id] = session;
            return Json.O("sessionId", session.Id);
        }

        private static object ListSessions(RpcRequest req)
        {
            string filter = Json.GetString(req.Params, "cwd");
            List<AcpSession> rows = new List<AcpSession>();
            foreach (AcpSession s in Sessions.Values)
            {
                if (filter != null && !string.Equals(s.Cwd, filter, StringComparison.OrdinalIgnoreCase)) continue;
                rows.Add(s);
            }
            rows.Sort(delegate(AcpSession a, AcpSession b) { return b.UpdatedAtUtc.CompareTo(a.UpdatedAtUtc); });
            List<object> list = new List<object>();
            for (int i = 0; i < rows.Count; i++)
            {
                list.Add(Json.O(
                    "sessionId", rows[i].Id,
                    "cwd", rows[i].Cwd,
                    "title", SessionTitle,
                    "updatedAt", rows[i].UpdatedAtUtc.ToString("o")));
            }
            return Json.O("sessions", list);
        }

        private static object Prompt(RpcRequest req, JsonRpcWriter writer)
        {
            string sessionId = Json.GetString(req.Params, "sessionId");
            if (string.IsNullOrEmpty(sessionId)) throw new RpcErrorException(Rpc.InvalidParams, "sessionId is required.");
            AcpSession session;
            if (!Sessions.TryGetValue(sessionId, out session))
                throw new RpcErrorException(Rpc.InvalidParams, "Unknown session.");
            object promptObj = Json.Get(req.Params, "prompt");
            List<object> prompt = promptObj as List<object>;
            if (prompt == null || prompt.Count == 0)
                throw new RpcErrorException(Rpc.InvalidParams, "prompt is required.");

            StringBuilder text = new StringBuilder();
            bool textOnly = true;
            for (int i = 0; i < prompt.Count; i++)
            {
                Dictionary<string, object> block = prompt[i] as Dictionary<string, object>;
                if (block == null || Json.GetString(block, "type") != "text") { textOnly = false; continue; }
                string part = Json.GetString(block, "text");
                if (part == null) { textOnly = false; continue; }
                if (text.Length > 0) text.Append('\n');
                if (text.Length + part.Length > 65536) { textOnly = false; break; }
                text.Append(part);
            }

            string reply;
            if (!textOnly || text.Length == 0)
            {
                reply = HelpText;
            }
            else if (IsStatusPrompt(text.ToString()))
            {
                try
                {
                    Store store = new Store();
                    reply = StatusText.BuildStatusReport(store);
                }
                catch (MvException ex)
                {
                    reply = StatusUnavailablePrefix + ex.Message + "\n\n" + StatusText.ReadOnlyNote;
                }
            }
            else
            {
                reply = HelpText;
            }

            SendAgentText(writer, sessionId, reply);
            session.UpdatedAtUtc = DateTime.UtcNow;
            return Json.O("stopReason", "end_turn");
        }

        private static bool IsStatusPrompt(string raw)
        {
            string normalized = raw.Trim().ToLowerInvariant();
            for (int i = 0; i < StatusPhrases.Length; i++)
                if (normalized == StatusPhrases[i]) return true;
            return false;
        }

        private static void SendAgentText(JsonRpcWriter writer, string sessionId, string text)
        {
            writer.SendNotification("session/update", Json.O(
                "sessionId", sessionId,
                "update", Json.O(
                    "sessionUpdate", "agent_message_chunk",
                    "content", Json.O("type", "text", "text", text))));
        }
    }
}
