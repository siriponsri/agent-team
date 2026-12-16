using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace ModelVoyage
{
    /// <summary>Human-readable read-only summaries for CLI output and ACP status replies.</summary>
    public static class StatusText
    {
        public const string ReadOnlyNote = "This local agent is read-only. It cannot run coding tasks, edit files, submit jobs or access models.";

        public static string AccountSummary(Dictionary<string, object> me)
        {
            if (me == null) return "Account: unavailable";
            StringBuilder sb = new StringBuilder();
            sb.Append("Account: ").Append(Safe(Json.GetString(me, "email"), 254, "unknown")).Append('\n');
            sb.Append("Role: ").Append(Safe(Json.GetString(me, "role"), 32, "unknown")).Append('\n');
            sb.Append("Status: ").Append(Safe(Json.GetString(me, "status"), 32, "unknown")).Append('\n');
            sb.Append("Access window: ")
              .Append(Safe(Json.GetString(me, "start"), 16, "unknown"))
              .Append(" to ")
              .Append(Safe(Json.GetString(me, "end"), 16, "unknown"))
              .Append(" (Asia/Bangkok)\n");
            long? used = Json.GetLong(me, "used");
            long? limit = Json.GetLong(me, "limit");
            sb.Append("Daily quota: ")
              .Append(used.HasValue ? used.Value.ToString(CultureInfo.InvariantCulture) : "unknown")
              .Append(" used of ")
              .Append(limit.HasValue ? limit.Value.ToString(CultureInfo.InvariantCulture) : "unknown")
              .Append('\n');
            bool? mustChange = Json.GetBool(me, "mustChange");
            if (mustChange.HasValue && mustChange.Value)
                sb.Append("Password change is required before API keys can be used.\n");
            return sb.ToString();
        }

        public static string BuildStatusReport(Store store)
        {
            ApiResult me;
            try
            {
                me = ApiClient.GetMe(store);
            }
            catch (MvException ex)
            {
                return "AI Operations status unavailable: " + ex.Message + "\n\n" + ReadOnlyNote;
            }
            StringBuilder sb = new StringBuilder();
            sb.Append("AI Operations read-only status\n\n");
            sb.Append(AccountSummary(me.Data));
            sb.Append('\n');
            try
            {
                ApiResult voyage = ApiClient.GetVoyage(store);
                sb.Append(FormatFleet(voyage.Data));
            }
            catch (MvException ex)
            {
                sb.Append("Fleet status unavailable: ").Append(ex.Message).Append('\n');
            }
            sb.Append('\n').Append(ReadOnlyNote).Append('\n');
            return Cap(sb.ToString(), 12000);
        }

        public static string FormatFleet(Dictionary<string, object> voyage)
        {
            if (voyage == null) return "Fleet: unavailable\n";
            List<object> servers = Json.AsArray(Json.Get(voyage, "servers"));
            List<object> aliases = Json.AsArray(Json.Get(voyage, "models"));
            StringBuilder sb = new StringBuilder();
            if (servers == null || servers.Count == 0)
            {
                sb.Append("Fleet: no servers reported\n");
            }
            else
            {
                int online = 0;
                for (int i = 0; i < servers.Count; i++)
                {
                    Dictionary<string, object> s = Json.AsObject(servers[i]);
                    if (s != null && Json.GetBool(s, "online") == true) online++;
                }
                sb.Append("Fleet: ").Append(servers.Count.ToString(CultureInfo.InvariantCulture))
                  .Append(servers.Count == 1 ? " server, " : " servers, ")
                  .Append(online.ToString(CultureInfo.InvariantCulture)).Append(" online\n");
                int shown = Math.Min(servers.Count, 12);
                for (int i = 0; i < shown; i++)
                {
                    Dictionary<string, object> s = Json.AsObject(servers[i]);
                    if (s == null) { sb.Append("Server entry ").Append((i + 1).ToString(CultureInfo.InvariantCulture)).Append(": invalid entry\n"); continue; }
                    AppendServer(sb, s);
                }
                if (servers.Count > shown)
                    sb.Append("Remaining servers omitted: ").Append((servers.Count - shown).ToString(CultureInfo.InvariantCulture)).Append('\n');
            }
            if (aliases == null || aliases.Count == 0)
            {
                sb.Append("Model aliases: none registered\n");
            }
            else
            {
                sb.Append("Model aliases: ").Append(aliases.Count.ToString(CultureInfo.InvariantCulture)).Append('\n');
                int shown = Math.Min(aliases.Count, 16);
                for (int i = 0; i < shown; i++)
                {
                    Dictionary<string, object> a = Json.AsObject(aliases[i]);
                    if (a == null) continue;
                    sb.Append("Alias ").Append(Safe(Json.GetString(a, "name"), 80, "unnamed"))
                      .Append(": matches ").Append(Safe(Json.GetString(a, "match"), 120, "unknown"))
                      .Append(" on server ").Append(Safe(Json.GetString(a, "serverId"), 80, "unknown"));
                    if (Json.GetBool(a, "enabled") == false) sb.Append(" (disabled)");
                    sb.Append('\n');
                }
                if (aliases.Count > shown)
                    sb.Append("Remaining aliases omitted: ").Append((aliases.Count - shown).ToString(CultureInfo.InvariantCulture)).Append('\n');
            }
            return sb.ToString();
        }

        private static void AppendServer(StringBuilder sb, Dictionary<string, object> s)
        {
            string name = Json.GetString(s, "name");
            if (string.IsNullOrEmpty(name)) name = Json.GetString(s, "id");
            bool online = Json.GetBool(s, "online") == true;
            sb.Append("Server ").Append(Safe(name, 120, "unnamed")).Append(": ").Append(online ? "online" : "offline");
            if (Json.GetBool(s, "enabled") == false) sb.Append(", disabled");
            Dictionary<string, object> sample = Json.AsObject(Json.Get(s, "sample"));
            if (sample == null)
            {
                sb.Append(", no telemetry sample yet\n");
                return;
            }
            string cpu = NumberText(Json.Get(sample, "cpu"));
            if (cpu != null) sb.Append(", CPU ").Append(cpu).Append('%');
            string ram = RatioText(sample, "ram", "ramTotal");
            if (ram != null) sb.Append(", RAM ").Append(ram);
            List<object> gpus = Json.AsArray(Json.Get(sample, "gpus"));
            if (gpus != null && gpus.Count > 0)
            {
                double maxUtil = -1;
                double maxVram = -1;
                for (int i = 0; i < gpus.Count; i++)
                {
                    Dictionary<string, object> g = Json.AsObject(gpus[i]);
                    if (g == null) continue;
                    double? util = Json.GetDouble(g, "util");
                    if (util.HasValue && util.Value > maxUtil) maxUtil = util.Value;
                    double? vram = Json.GetDouble(g, "vram");
                    double? vramTotal = Json.GetDouble(g, "vramTotal");
                    if (vram.HasValue && vramTotal.HasValue && vramTotal.Value > 0)
                    {
                        double p = vram.Value * 100.0 / vramTotal.Value;
                        if (p > maxVram) maxVram = p;
                    }
                }
                sb.Append(", GPUs ").Append(gpus.Count.ToString(CultureInfo.InvariantCulture));
                if (maxUtil >= 0) sb.Append(" (max util ").Append(maxUtil.ToString("0.#", CultureInfo.InvariantCulture)).Append("%)");
                if (maxVram >= 0) sb.Append(" (max VRAM ").Append(maxVram.ToString("0.#", CultureInfo.InvariantCulture)).Append("%)");
            }
            List<object> models = Json.AsArray(Json.Get(sample, "models"));
            if (models != null)
            {
                int loaded = 0, errors = 0;
                for (int i = 0; i < models.Count; i++)
                {
                    Dictionary<string, object> m = Json.AsObject(models[i]);
                    if (m == null) continue;
                    string status = Json.GetString(m, "status");
                    if (status == "loaded") loaded++;
                    if (status == "error") errors++;
                }
                sb.Append(", models ").Append(loaded.ToString(CultureInfo.InvariantCulture))
                  .Append(" of ").Append(models.Count.ToString(CultureInfo.InvariantCulture)).Append(" loaded");
                if (errors > 0) sb.Append(", ").Append(errors.ToString(CultureInfo.InvariantCulture)).Append(" in error");
            }
            List<object> issues = Json.AsArray(Json.Get(sample, "issues"));
            if (issues != null && issues.Count > 0)
            {
                sb.Append(", issues: ");
                int limit = Math.Min(issues.Count, 6);
                for (int i = 0; i < limit; i++)
                {
                    if (i > 0) sb.Append(", ");
                    sb.Append(Safe(issues[i] as string, 60, "unknown"));
                }
                if (issues.Count > limit) sb.Append(", +").Append((issues.Count - limit).ToString(CultureInfo.InvariantCulture)).Append(" more");
            }
            sb.Append('\n');
        }

        private static string RatioText(Dictionary<string, object> d, string partKey, string totalKey)
        {
            double? part = Json.GetDouble(d, partKey);
            double? total = Json.GetDouble(d, totalKey);
            if (!part.HasValue) return null;
            if (total.HasValue && total.Value > 0)
            {
                double pct = part.Value * 100.0 / total.Value;
                return part.Value.ToString("0.##", CultureInfo.InvariantCulture) + " of " +
                       total.Value.ToString("0.##", CultureInfo.InvariantCulture) + " (" +
                       pct.ToString("0.#", CultureInfo.InvariantCulture) + "%)";
            }
            return part.Value.ToString("0.##", CultureInfo.InvariantCulture);
        }

        private static string NumberText(object v)
        {
            if (v is long) return ((long)v).ToString(CultureInfo.InvariantCulture);
            if (v is int) return ((int)v).ToString(CultureInfo.InvariantCulture);
            if (v is double)
            {
                double d = (double)v;
                if (double.IsNaN(d) || double.IsInfinity(d)) return null;
                return d.ToString("0.##", CultureInfo.InvariantCulture);
            }
            return null;
        }

        private static string Safe(string value, int max, string fallback)
        {
            if (string.IsNullOrEmpty(value)) return fallback;
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < value.Length && sb.Length < max; i++)
            {
                char c = value[i];
                if (c == '\r' || c == '\n' || c == '\t') sb.Append(' ');
                else if (c < 0x20 || c == 0x7f) continue;
                else sb.Append(c);
            }
            string text = sb.ToString().Trim();
            if (text.Length == 0) return fallback;
            if (value.Length > max) text += "...";
            return text;
        }

        private static string Cap(string text, int max)
        {
            if (text.Length <= max) return text;
            int cut = text.LastIndexOf('\n', max - 1);
            if (cut < max / 2) cut = max - 20;
            return text.Substring(0, cut) + "\nOutput truncated.\n";
        }
    }
}
