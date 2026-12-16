using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace ModelVoyage
{
    public sealed class ProtocolLineException : Exception
    {
        public ProtocolLineException(string message) : base(message) { }
    }

    /// <summary>Byte-oriented, bounded newline reader. Never lets one peer message allocate unbounded memory.</summary>
    public sealed class LineReader
    {
        private readonly Stream _input;
        private readonly int _maxBytes;
        private readonly byte[] _buffer = new byte[8192];
        private int _pos;
        private int _len;
        private readonly MemoryStream _line = new MemoryStream();
        private static readonly UTF8Encoding StrictUtf8 = new UTF8Encoding(false, true);

        public LineReader(Stream input, int maxBytes)
        {
            _input = input;
            _maxBytes = maxBytes;
        }

        public string ReadLine()
        {
            _line.SetLength(0);
            while (true)
            {
                if (_pos >= _len)
                {
                    _len = _input.Read(_buffer, 0, _buffer.Length);
                    _pos = 0;
                    if (_len <= 0)
                    {
                        if (_line.Length == 0) return null;
                        return DecodeLine();
                    }
                }
                byte b = _buffer[_pos++];
                if (b == (byte)'\n') return DecodeLine();
                _line.WriteByte(b);
                if (_line.Length > _maxBytes)
                    throw new ProtocolLineException("Message exceeds the size limit.");
            }
        }

        private string DecodeLine()
        {
            byte[] bytes = _line.ToArray();
            int length = bytes.Length;
            if (length > 0 && bytes[length - 1] == (byte)'\r') length--;
            return StrictUtf8.GetString(bytes, 0, length);
        }
    }

    public sealed class JsonRpcWriter
    {
        private readonly StreamWriter _writer;
        private readonly object _gate = new object();

        public JsonRpcWriter(Stream output)
        {
            _writer = new StreamWriter(output, new UTF8Encoding(false));
            _writer.NewLine = "\n";
            _writer.AutoFlush = false;
        }

        public void Send(object message)
        {
            string text = Json.Stringify(message);
            lock (_gate)
            {
                _writer.Write(text);
                _writer.Write('\n');
                _writer.Flush();
            }
        }

        public void SendResult(object id, object result)
        {
            Send(Json.O("jsonrpc", "2.0", "id", id, "result", result));
        }

        public void SendError(object id, int code, string message)
        {
            Send(Json.O("jsonrpc", "2.0", "id", id, "error", Json.O("code", (long)code, "message", message)));
        }

        public void SendNotification(string method, Dictionary<string, object> parameters)
        {
            Send(Json.O("jsonrpc", "2.0", "method", method, "params", parameters));
        }
    }

    public sealed class RpcRequest
    {
        public string Method;
        public Dictionary<string, object> Params;
        public object Id;
        public bool HasId;
        public bool IsNotification { get { return !HasId; } }
    }

    public sealed class RpcErrorException : Exception
    {
        public readonly int Code;
        public RpcErrorException(int code, string message) : base(message) { Code = code; }
    }

    public delegate object RpcMethodHandler(RpcRequest request, JsonRpcWriter writer);

    public static class Rpc
    {
        public const int ParseError = -32700;
        public const int InvalidRequest = -32600;
        public const int MethodNotFound = -32601;
        public const int InvalidParams = -32602;
        public const int InternalError = -32603;

        public static int RunLoop(LineReader input, JsonRpcWriter output, RpcMethodHandler handler)
        {
            while (true)
            {
                string line;
                try
                {
                    line = input.ReadLine();
                }
                catch (ProtocolLineException ex)
                {
                    output.SendError(null, ParseError, ex.Message);
                    return 1;
                }
                catch (DecoderFallbackException)
                {
                    output.SendError(null, ParseError, "Parse error");
                    continue;
                }
                catch (IOException)
                {
                    return 0;
                }
                if (line == null) return 0;
                if (line.Trim().Length == 0) continue;

                object parsed;
                try { parsed = Json.Parse(line); }
                catch (FormatException) { output.SendError(null, ParseError, "Parse error"); continue; }
                catch (ArgumentException) { output.SendError(null, ParseError, "Parse error"); continue; }

                if (parsed is List<object>)
                {
                    output.SendError(null, InvalidRequest, "Batch requests are not supported");
                    continue;
                }
                Dictionary<string, object> dict = parsed as Dictionary<string, object>;
                if (dict == null)
                {
                    output.SendError(null, InvalidRequest, "Invalid Request");
                    continue;
                }
                bool hasId = dict.ContainsKey("id");
                object id = hasId ? dict["id"] : null;
                string method = Json.GetString(dict, "method");
                if (method == null || method.Length == 0)
                {
                    bool looksLikeResponse = hasId && (dict.ContainsKey("result") || dict.ContainsKey("error"));
                    if (!looksLikeResponse) output.SendError(hasId ? id : null, InvalidRequest, "Invalid Request");
                    continue;
                }
                if (hasId && !(id == null || id is string || id is long))
                {
                    output.SendError(null, InvalidRequest, "Invalid Request");
                    continue;
                }
                Dictionary<string, object> prms = new Dictionary<string, object>();
                if (dict.ContainsKey("params") && dict["params"] != null)
                {
                    Dictionary<string, object> p = dict["params"] as Dictionary<string, object>;
                    if (p == null)
                    {
                        if (hasId) output.SendError(id, InvalidParams, "Invalid params");
                        continue;
                    }
                    prms = p;
                }
                RpcRequest req = new RpcRequest();
                req.Method = method;
                req.Params = prms;
                req.Id = id;
                req.HasId = hasId;
                try
                {
                    object result = handler(req, output);
                    if (hasId) output.SendResult(id, result ?? new Dictionary<string, object>());
                }
                catch (RpcErrorException ex)
                {
                    if (hasId) output.SendError(id, ex.Code, ex.Message);
                }
                catch (Exception)
                {
                    if (hasId) output.SendError(id, InternalError, "Internal error");
                }
            }
        }
    }
}
