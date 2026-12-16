using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Text;

namespace ModelVoyage
{
    public sealed class ApiResult
    {
        public string RawJson;
        public Dictionary<string, object> Data;
    }

    /// <summary>Read-only HTTPS client for the two portal routes. Redirects, weak TLS, proxies and oversized reads fail closed.</summary>
    public static class ApiClient
    {
        public const string MeRoute = "/api/v1/me";
        public const string VoyageRoute = "/api/v1/voyage";
        public const int MaxMeBytes = 65536;
        public const int MaxVoyageBytes = 524288;
        private const int TimeoutMs = 10000;

        static ApiClient()
        {
            // Enforce TLS 1.2 or newer through the operating system certificate chain validator.
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            ServicePointManager.Expect100Continue = false;
        }

        public static ApiResult GetMe(Store store)
        {
            LauncherConfig cfg = RequireConfig(store);
            string key = store.ReadSecret();
            return Fetch(cfg.Origin, key, MeRoute, MaxMeBytes);
        }

        public static ApiResult GetVoyage(Store store)
        {
            LauncherConfig cfg = RequireConfig(store);
            string key = store.ReadSecret();
            return Fetch(cfg.Origin, key, VoyageRoute, MaxVoyageBytes);
        }

        public static ApiResult GetMe(string origin, string key)
        {
            return Fetch(origin, key, MeRoute, MaxMeBytes);
        }

        public static ApiResult GetVoyage(string origin, string key)
        {
            return Fetch(origin, key, VoyageRoute, MaxVoyageBytes);
        }

        private static LauncherConfig RequireConfig(Store store)
        {
            LauncherConfig cfg = store.LoadConfig();
            if (cfg == null)
                throw new MvException("Agent Team Launcher is not configured for this Windows user. Run install.exe first.");
            return cfg;
        }

        private static ApiResult Fetch(string origin, string apiKey, string route, int maxBytes)
        {
            string normalized = OriginPolicy.Normalize(origin);
            string key = ApiKeyPolicy.NormalizeAndValidate(apiKey);
            Uri uri = new Uri(normalized + route, UriKind.Absolute);
            if (!OriginPolicy.IsRequestAllowed(uri, route))
                throw new MvException("Portal origin is not allowed.");

            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(uri);
            request.Method = "GET";
            request.AllowAutoRedirect = false;
            request.Timeout = TimeoutMs;
            request.ReadWriteTimeout = TimeoutMs;
            request.KeepAlive = false;
            request.Proxy = null;
            request.AutomaticDecompression = DecompressionMethods.None;
            request.Accept = "application/json";
            request.UserAgent = "ModelVoyage-Windows/" + Store.LauncherVersion;
            request.Headers["Authorization"] = "Bearer " + key;

            HttpWebResponse response = null;
            try
            {
                try
                {
                    response = (HttpWebResponse)request.GetResponse();
                }
                catch (WebException ex)
                {
                    HttpWebResponse errorResponse = ex.Response as HttpWebResponse;
                    if (errorResponse != null)
                    {
                        int code = (int)errorResponse.StatusCode;
                        errorResponse.Close();
                        throw StatusError(code);
                    }
                    if (ex.Status == WebExceptionStatus.Timeout)
                        throw new MvException("Portal request timed out.");
                    throw new MvException("Could not reach the portal over a trusted connection.");
                }
                int status = (int)response.StatusCode;
                if (status != 200) throw StatusError(status);

                string encoding = response.Headers["Content-Encoding"];
                if (!string.IsNullOrEmpty(encoding) && !string.Equals(encoding.Trim(), "identity", StringComparison.OrdinalIgnoreCase))
                    throw new MvException("Portal returned an unsupported content encoding.");

                string contentType = response.ContentType ?? "";
                string mediaType = contentType.Split(';')[0].Trim().ToLowerInvariant();
                if (mediaType != "application/json")
                    throw new MvException("Portal returned an unexpected content type.");

                if (response.ContentLength > maxBytes)
                    throw new MvException("Portal response exceeds the size limit.");

                byte[] body;
                using (Stream stream = response.GetResponseStream())
                {
                    if (stream == null) throw new MvException("Portal returned an empty response.");
                    using (MemoryStream ms = new MemoryStream())
                    {
                        byte[] buffer = new byte[16384];
                        int n;
                        while ((n = stream.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            if (ms.Length + n > maxBytes)
                                throw new MvException("Portal response exceeds the size limit.");
                            ms.Write(buffer, 0, n);
                        }
                        body = ms.ToArray();
                    }
                }

                string text;
                Dictionary<string, object> data;
                try
                {
                    text = new UTF8Encoding(false, true).GetString(body);
                }
                catch (DecoderFallbackException)
                {
                    throw new MvException("Portal returned invalid UTF-8 data.");
                }
                try
                {
                    data = Json.ParseObject(text);
                }
                catch (FormatException)
                {
                    throw new MvException("Portal returned invalid JSON.");
                }
                ApiResult result = new ApiResult();
                result.RawJson = text;
                result.Data = data;
                return result;
            }
            finally
            {
                if (response != null) response.Close();
            }
        }

        private static MvException StatusError(int code)
        {
            if (code >= 300 && code <= 399)
                return new MvException("Portal redirect was blocked (HTTP " + code + "). Use the portal origin directly.");
            if (code == 401)
                return new MvException("API key was rejected (HTTP 401). Check the personal API key.");
            if (code == 403)
                return new MvException("Portal denied access (HTTP 403). Check account status, access window and key permissions.");
            if (code == 429)
                return new MvException("Portal quota or rate limit reached (HTTP 429).");
            if (code == 503)
                return new MvException("Portal or AI Operations feed is unavailable (HTTP 503).");
            return new MvException("Portal request failed (HTTP " + code + ").");
        }
    }
}
