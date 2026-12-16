using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace ModelVoyage
{
    /// <summary>Small strict JSON reader/writer. No external dependencies, no reflection.</summary>
    public static class Json
    {
        public const int MaxDepth = 64;

        public static Dictionary<string, object> O(params object[] kv)
        {
            if (kv == null) return new Dictionary<string, object>();
            if ((kv.Length % 2) != 0) throw new ArgumentException("Object requires key/value pairs.");
            Dictionary<string, object> d = new Dictionary<string, object>();
            for (int i = 0; i < kv.Length; i += 2)
            {
                string k = kv[i] as string;
                if (k == null) throw new ArgumentException("Object key must be a string.");
                d[k] = kv[i + 1];
            }
            return d;
        }

        public static List<object> A(params object[] items)
        {
            List<object> l = new List<object>();
            if (items != null) l.AddRange(items);
            return l;
        }

        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("Empty JSON.");
            Parser p = new Parser(text);
            object value = p.ParseDocument();
            return value;
        }

        public static Dictionary<string, object> ParseObject(string text)
        {
            Dictionary<string, object> d = Parse(text) as Dictionary<string, object>;
            if (d == null) throw new FormatException("JSON root is not an object.");
            return d;
        }

        public static string Stringify(object value)
        {
            StringBuilder sb = new StringBuilder();
            Write(sb, value, 0, false);
            return sb.ToString();
        }

        public static string Pretty(object value)
        {
            StringBuilder sb = new StringBuilder();
            Write(sb, value, 0, true);
            return sb.ToString();
        }

        public static Dictionary<string, object> AsObject(object value)
        {
            return value as Dictionary<string, object>;
        }

        public static List<object> AsArray(object value)
        {
            return value as List<object>;
        }

        public static string GetString(Dictionary<string, object> o, string key)
        {
            object v;
            if (o != null && o.TryGetValue(key, out v) && v is string) return (string)v;
            return null;
        }

        public static long? GetLong(Dictionary<string, object> o, string key)
        {
            object v;
            if (o == null || !o.TryGetValue(key, out v) || v == null) return null;
            if (v is long) return (long)v;
            if (v is int) return (long)(int)v;
            if (v is double)
            {
                double d = (double)v;
                if (!double.IsNaN(d) && !double.IsInfinity(d) && d >= long.MinValue && d <= long.MaxValue && Math.Floor(d) == d)
                    return (long)d;
            }
            return null;
        }

        public static double? GetDouble(Dictionary<string, object> o, string key)
        {
            object v;
            if (o == null || !o.TryGetValue(key, out v) || v == null) return null;
            if (v is double) return (double)v;
            if (v is long) return (double)(long)v;
            if (v is int) return (double)(int)v;
            return null;
        }

        public static bool? GetBool(Dictionary<string, object> o, string key)
        {
            object v;
            if (o != null && o.TryGetValue(key, out v) && v is bool) return (bool)v;
            return null;
        }

        public static object Get(Dictionary<string, object> o, string key)
        {
            object v;
            if (o != null && o.TryGetValue(key, out v)) return v;
            return null;
        }

        private static void Write(StringBuilder sb, object value, int depth, bool pretty)
        {
            if (depth > MaxDepth) throw new FormatException("JSON nesting is too deep.");
            if (value == null)
            {
                sb.Append("null");
                return;
            }
            string s = value as string;
            if (s != null)
            {
                WriteString(sb, s);
                return;
            }
            if (value is bool)
            {
                sb.Append(((bool)value) ? "true" : "false");
                return;
            }
            if (value is int || value is long || value is short || value is byte || value is uint)
            {
                sb.Append(Convert.ToString(value, CultureInfo.InvariantCulture));
                return;
            }
            if (value is double || value is float || value is decimal)
            {
                double d = Convert.ToDouble(value, CultureInfo.InvariantCulture);
                if (double.IsNaN(d) || double.IsInfinity(d)) throw new FormatException("Non-finite number.");
                sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
                return;
            }
            IDictionary<string, object> dict = value as IDictionary<string, object>;
            if (dict != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (KeyValuePair<string, object> kv in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    if (pretty) { sb.Append('\n'); Indent(sb, depth + 1); }
                    WriteString(sb, kv.Key);
                    sb.Append(pretty ? ": " : ":");
                    Write(sb, kv.Value, depth + 1, pretty);
                }
                if (pretty && !first) { sb.Append('\n'); Indent(sb, depth); }
                sb.Append('}');
                return;
            }
            IEnumerable list = value as IEnumerable;
            if (list != null)
            {
                sb.Append('[');
                bool first = true;
                foreach (object item in list)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    if (pretty) { sb.Append('\n'); Indent(sb, depth + 1); }
                    Write(sb, item, depth + 1, pretty);
                }
                if (pretty && !first) { sb.Append('\n'); Indent(sb, depth); }
                sb.Append(']');
                return;
            }
            throw new FormatException("Unsupported JSON value.");
        }

        private static void Indent(StringBuilder sb, int depth)
        {
            for (int i = 0; i < depth; i++) sb.Append("  ");
        }

        private static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20 || c == '\u2028' || c == '\u2029')
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
        }

        private sealed class Parser
        {
            private readonly string _s;
            private int _i;
            private int _depth;

            public Parser(string s)
            {
                _s = s;
                _i = 0;
            }

            public object ParseDocument()
            {
                SkipWs();
                object value = ParseValue();
                SkipWs();
                if (_i != _s.Length) throw new FormatException("Trailing JSON data.");
                return value;
            }

            private void SkipWs()
            {
                while (_i < _s.Length)
                {
                    char c = _s[_i];
                    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') { _i++; continue; }
                    break;
                }
            }

            private object ParseValue()
            {
                SkipWs();
                if (_i >= _s.Length) throw new FormatException("Unexpected end of JSON.");
                char c = _s[_i];
                if (c == '{') return ParseObject();
                if (c == '[') return ParseArray();
                if (c == '"') return ParseString();
                if (c == 't') { ExpectLiteral("true"); return true; }
                if (c == 'f') { ExpectLiteral("false"); return false; }
                if (c == 'n') { ExpectLiteral("null"); return null; }
                if (c == '-' || (c >= '0' && c <= '9')) return ParseNumber();
                throw new FormatException("Invalid JSON value.");
            }

            private void ExpectLiteral(string literal)
            {
                if (_i + literal.Length > _s.Length || string.CompareOrdinal(_s, _i, literal, 0, literal.Length) != 0)
                    throw new FormatException("Invalid JSON literal.");
                _i += literal.Length;
            }

            private Dictionary<string, object> ParseObject()
            {
                _depth++;
                if (_depth > MaxDepth) throw new FormatException("JSON nesting is too deep.");
                _i++; // {
                Dictionary<string, object> d = new Dictionary<string, object>();
                SkipWs();
                if (_i < _s.Length && _s[_i] == '}') { _i++; _depth--; return d; }
                while (true)
                {
                    SkipWs();
                    if (_i >= _s.Length || _s[_i] != '"') throw new FormatException("Object key expected.");
                    string key = ParseString();
                    if (d.ContainsKey(key)) throw new FormatException("Duplicate JSON key.");
                    SkipWs();
                    if (_i >= _s.Length || _s[_i] != ':') throw new FormatException("Colon expected.");
                    _i++;
                    object value = ParseValue();
                    d[key] = value;
                    SkipWs();
                    if (_i >= _s.Length) throw new FormatException("Unterminated object.");
                    char c = _s[_i];
                    if (c == ',') { _i++; continue; }
                    if (c == '}') { _i++; break; }
                    throw new FormatException("Invalid object separator.");
                }
                _depth--;
                return d;
            }

            private List<object> ParseArray()
            {
                _depth++;
                if (_depth > MaxDepth) throw new FormatException("JSON nesting is too deep.");
                _i++; // [
                List<object> list = new List<object>();
                SkipWs();
                if (_i < _s.Length && _s[_i] == ']') { _i++; _depth--; return list; }
                while (true)
                {
                    object value = ParseValue();
                    list.Add(value);
                    SkipWs();
                    if (_i >= _s.Length) throw new FormatException("Unterminated array.");
                    char c = _s[_i];
                    if (c == ',') { _i++; continue; }
                    if (c == ']') { _i++; break; }
                    throw new FormatException("Invalid array separator.");
                }
                _depth--;
                return list;
            }

            private string ParseString()
            {
                _i++; // opening quote
                StringBuilder sb = new StringBuilder();
                while (_i < _s.Length)
                {
                    char c = _s[_i++];
                    if (c == '"') return sb.ToString();
                    if (c < 0x20) throw new FormatException("Control character in string.");
                    if (c != '\\') { sb.Append(c); continue; }
                    if (_i >= _s.Length) throw new FormatException("Unterminated escape.");
                    char e = _s[_i++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (_i + 4 > _s.Length) throw new FormatException("Bad unicode escape.");
                            int code = 0;
                            for (int k = 0; k < 4; k++)
                            {
                                char h = _s[_i++];
                                int v;
                                if (h >= '0' && h <= '9') v = h - '0';
                                else if (h >= 'a' && h <= 'f') v = 10 + (h - 'a');
                                else if (h >= 'A' && h <= 'F') v = 10 + (h - 'A');
                                else throw new FormatException("Bad unicode escape.");
                                code = (code << 4) | v;
                            }
                            sb.Append((char)code);
                            break;
                        default:
                            throw new FormatException("Bad escape.");
                    }
                }
                throw new FormatException("Unterminated string.");
            }

            private object ParseNumber()
            {
                int start = _i;
                if (_s[_i] == '-') _i++;
                if (_i >= _s.Length) throw new FormatException("Bad number.");
                if (_s[_i] == '0') { _i++; }
                else if (_s[_i] >= '1' && _s[_i] <= '9')
                {
                    while (_i < _s.Length && _s[_i] >= '0' && _s[_i] <= '9') _i++;
                }
                else throw new FormatException("Bad number.");
                bool isFloat = false;
                if (_i < _s.Length && _s[_i] == '.')
                {
                    isFloat = true;
                    _i++;
                    int digits = 0;
                    while (_i < _s.Length && _s[_i] >= '0' && _s[_i] <= '9') { _i++; digits++; }
                    if (digits == 0) throw new FormatException("Bad number.");
                }
                if (_i < _s.Length && (_s[_i] == 'e' || _s[_i] == 'E'))
                {
                    isFloat = true;
                    _i++;
                    if (_i < _s.Length && (_s[_i] == '+' || _s[_i] == '-')) _i++;
                    int digits = 0;
                    while (_i < _s.Length && _s[_i] >= '0' && _s[_i] <= '9') { _i++; digits++; }
                    if (digits == 0) throw new FormatException("Bad number.");
                }
                string token = _s.Substring(start, _i - start);
                if (!isFloat)
                {
                    long l;
                    if (long.TryParse(token, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out l)) return l;
                }
                double d;
                if (!double.TryParse(token, NumberStyles.Float, CultureInfo.InvariantCulture, out d) || double.IsNaN(d) || double.IsInfinity(d))
                    throw new FormatException("Bad number.");
                return d;
            }
        }
    }
}
