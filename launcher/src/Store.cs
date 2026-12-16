using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;

namespace ModelVoyage
{
    public sealed class MvException : Exception
    {
        public MvException(string message) : base(message) { }
    }

    public sealed class LauncherConfig
    {
        public string Origin;
        public string InstalledAt;
        public string LauncherVersion;
    }

    public static class ApiKeyPolicy
    {
        public static string NormalizeAndValidate(string input)
        {
            if (input == null) throw new MvException("Personal API key is required.");
            string key = input.Trim();
            if (key.Length < 12 || key.Length > 512)
                throw new MvException("Personal API key format is invalid.");
            if (!key.StartsWith("mv_", StringComparison.Ordinal))
                throw new MvException("Personal API key must start with mv_.");
            for (int i = 0; i < key.Length; i++)
            {
                char c = key[i];
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
                if (!ok) throw new MvException("Personal API key format is invalid.");
            }
            return key;
        }
    }

    public static class OriginPolicy
    {
        /// <summary>Validates an origin and returns its normalized scheme://host[:port] form.</summary>
        public static string Normalize(string input)
        {
            if (input == null) throw new MvException("Portal origin is required.");
            string text = input.Trim();
            if (text.Length == 0) throw new MvException("Portal origin is required.");
            if (text.Length > 512) throw new MvException("Portal origin is too long.");
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c <= 0x20 || c == 0x7f || c == '\\')
                    throw new MvException("Portal origin contains unsupported characters.");
            }
            Uri uri;
            if (!Uri.TryCreate(text, UriKind.Absolute, out uri))
                throw new MvException("Portal origin is not a valid URL.");
            CheckUri(uri, null);
            string authority = uri.GetLeftPart(UriPartial.Authority);
            return authority.ToLowerInvariant();
        }

        public static bool IsAllowed(Uri uri)
        {
            try
            {
                CheckUri(uri, null);
                return true;
            }
            catch (MvException)
            {
                return false;
            }
        }

        public static bool IsRequestAllowed(Uri uri, string expectedRoute)
        {
            try
            {
                CheckUri(uri, expectedRoute);
                return true;
            }
            catch (MvException)
            {
                return false;
            }
        }

        private static void CheckUri(Uri uri, string expectedRoute)
        {
            if (uri == null || !uri.IsAbsoluteUri) throw new MvException("Portal origin is not a valid URL.");
            if (uri.UserInfo.Length != 0) throw new MvException("Portal origin must not include a user name or password.");
            if (uri.Query.Length != 0 || uri.Fragment.Length != 0) throw new MvException("Portal origin must not include a query or fragment.");
            if (expectedRoute == null)
            {
                if (uri.AbsolutePath != "/" && uri.AbsolutePath.Length != 0) throw new MvException("Portal origin must not include a path.");
            }
            else
            {
                if (uri.AbsolutePath != expectedRoute) throw new MvException("Portal request path is not allowed.");
            }
            if (string.IsNullOrEmpty(uri.Host)) throw new MvException("Portal origin has no host.");
            bool https = string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
            if (https)
            {
                if (uri.Port <= 0) throw new MvException("Portal origin has an invalid port.");
                return;
            }
#if MODELVOYAGE_TEST
            // Synthetic test build only: loopback HTTP is permitted so tests never need a trusted certificate.
            bool http = string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase);
            if (http && uri.Host == "127.0.0.1" && uri.Port > 0 && uri.Port <= 65535) return;
#endif
            // Only the dedicated Windows SSH loopback forward. Never allow LAN HTTP.
            if (uri.Scheme == "http" && uri.Host == "127.0.0.1" && uri.Port == 18446) return;
            throw new MvException("Portal origin must use https:// or the private loopback tunnel.");
        }
    }

    /// <summary>Per-user storage: JSON settings plus an API key protected by Windows DPAPI (CurrentUser).</summary>
    public sealed class Store
    {
        public const string LauncherVersion = "1.0.0";
        private const int MaxConfigBytes = 65536;
        private const int MaxSecretBytes = 65536;
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("ModelVoyage.Windows.Launcher.v1");

        public readonly string Home;
        public string ConfigPath { get { return Path.Combine(Home, "config.json"); } }
        public string SecretPath { get { return Path.Combine(Home, "secret.dpapi"); } }
        public string LauncherPath { get { return Path.Combine(Home, "mv.exe"); } }

        public Store()
        {
            string custom = Environment.GetEnvironmentVariable("MODELVOYAGE_HOME");
            if (!string.IsNullOrEmpty(custom))
            {
                string full;
                try { full = Path.GetFullPath(custom); }
                catch (Exception) { throw new MvException("MODELVOYAGE_HOME must be an absolute path."); }
                if (!Path.IsPathRooted(custom)) throw new MvException("MODELVOYAGE_HOME must be an absolute path.");
                Home = full;
            }
            else
            {
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (string.IsNullOrEmpty(local)) throw new MvException("Local application data folder is unavailable.");
                Home = Path.Combine(local, "ModelVoyage");
            }
        }

        public bool ConfigExists { get { return File.Exists(ConfigPath); } }
        public bool SecretExists { get { return File.Exists(SecretPath); } }

        public void EnsureHome()
        {
            try
            {
                if (File.Exists(Home)) throw new MvException("The Agent Team Launcher data folder path is a file.");
                Directory.CreateDirectory(Home);
                RestrictDirectory(Home);
            }
            catch (MvException) { throw; }
            catch (Exception)
            {
                throw new MvException("Could not create or protect the Agent Team Launcher data folder for this Windows user.");
            }
        }

        public LauncherConfig LoadConfig()
        {
            if (!File.Exists(ConfigPath)) return null;
            Dictionary<string, object> doc;
            try
            {
                string text = DecodeUtf8(ReadFileCapped(ConfigPath, MaxConfigBytes));
                doc = Json.ParseObject(text);
            }
            catch (MvException) { throw; }
            catch (Exception)
            {
                throw new MvException("Saved configuration is invalid. Run install.exe to configure Agent Team Launcher again.");
            }
            long? schema = Json.GetLong(doc, "schema");
            if (schema != 1)
                throw new MvException("Saved configuration uses an unsupported schema. Run install.exe to configure Agent Team Launcher again.");
            LauncherConfig cfg = new LauncherConfig();
            cfg.Origin = OriginPolicy.Normalize(Json.GetString(doc, "origin"));
            cfg.InstalledAt = Json.GetString(doc, "installedAt");
            cfg.LauncherVersion = Json.GetString(doc, "launcherVersion");
            return cfg;
        }

        public string ReadSecret()
        {
            if (!File.Exists(SecretPath))
                throw new MvException("No API key is stored for this Windows user. Run install.exe to configure Agent Team Launcher.");
            byte[] blob = ReadFileCapped(SecretPath, MaxSecretBytes);
            byte[] plain = null;
            try
            {
                plain = ProtectedData.Unprotect(blob, Entropy, DataProtectionScope.CurrentUser);
                string key = DecodeUtf8(plain);
                return ApiKeyPolicy.NormalizeAndValidate(key);
            }
            catch (CryptographicException)
            {
                throw new MvException("Stored API key could not be decrypted for this Windows user. Run install.exe again.");
            }
            catch (DecoderFallbackException)
            {
                throw new MvException("Stored API key is invalid. Run install.exe again.");
            }
            finally
            {
                if (plain != null) Array.Clear(plain, 0, plain.Length);
            }
        }

        public void WriteSecret(string key)
        {
            string valid = ApiKeyPolicy.NormalizeAndValidate(key);
            byte[] plain = Encoding.UTF8.GetBytes(valid);
            try
            {
                byte[] blob = ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);
                WriteAtomic(SecretPath, blob);
                RestrictFile(SecretPath);
            }
            finally
            {
                Array.Clear(plain, 0, plain.Length);
            }
        }

        public void WriteConfig(string origin)
        {
            string normalized = OriginPolicy.Normalize(origin);
            Dictionary<string, object> doc = Json.O(
                "schema", 1,
                "origin", normalized,
                "installedAt", DateTime.UtcNow.ToString("o"),
                "launcherVersion", LauncherVersion);
            byte[] bytes = Encoding.UTF8.GetBytes(Json.Pretty(doc) + "\n");
            WriteAtomic(ConfigPath, bytes);
            RestrictFile(ConfigPath);
        }

        /// <summary>Copies the current executable to the per-user launcher path if it differs.</summary>
        public string InstallLauncher()
        {
            EnsureHome();
            string source;
            try { source = Assembly.GetExecutingAssembly().Location; }
            catch (Exception) { source = null; }
            if (string.IsNullOrEmpty(source) || !File.Exists(source))
                throw new MvException("Could not locate the running installer executable.");
            string target = LauncherPath;
            if (string.Equals(Path.GetFullPath(source), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
                return target;
            try
            {
                if (File.Exists(target))
                {
                    byte[] a = Sha256File(source);
                    byte[] b = Sha256File(target);
                    bool same = a.Length == b.Length;
                    for (int i = 0; same && i < a.Length; i++) same = a[i] == b[i];
                    if (same) return target;
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            string tmp = target + ".new-" + Guid.NewGuid().ToString("N");
            try
            {
                File.Copy(source, tmp, true);
                ReplaceFile(tmp, target);
                return target;
            }
            catch (IOException)
            {
                throw new MvException("Could not update the installed launcher. Close any running Agent Team Launcher client and try again.");
            }
            catch (UnauthorizedAccessException)
            {
                throw new MvException("Could not update the installed launcher. Close any running Agent Team Launcher client and try again.");
            }
            finally
            {
                TryDelete(tmp);
            }
        }

        public void SaveInstallation(string origin, string key)
        {
            string validKey = ApiKeyPolicy.NormalizeAndValidate(key);
            string validOrigin = OriginPolicy.Normalize(origin);
            InstallLauncher();
            try
            {
                WriteSecret(validKey);
                WriteConfig(validOrigin);
            }
            catch
            {
                if (!File.Exists(ConfigPath)) TryDelete(SecretPath);
                throw;
            }
        }

        public bool RemoveInstallation(out bool launcherRemoved)
        {
            TryDelete(SecretPath);
            TryDelete(ConfigPath);
            launcherRemoved = false;
            try
            {
                string current = Assembly.GetExecutingAssembly().Location;
                if (!string.Equals(Path.GetFullPath(current), Path.GetFullPath(LauncherPath), StringComparison.OrdinalIgnoreCase) && File.Exists(LauncherPath))
                {
                    File.Delete(LauncherPath);
                    launcherRemoved = true;
                }
            }
            catch (Exception) { launcherRemoved = false; }
            return !ConfigExists && !SecretExists;
        }

        private static byte[] ReadFileCapped(string path, int maxBytes)
        {
            FileInfo info = new FileInfo(path);
            if (info.Length > maxBytes) throw new MvException("Stored file exceeds the size limit.");
            using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                byte[] data = new byte[info.Length];
                int read = 0;
                while (read < data.Length)
                {
                    int n = fs.Read(data, read, data.Length - read);
                    if (n <= 0) break;
                    read += n;
                }
                if (read != data.Length) throw new MvException("Stored file changed while reading.");
                return data;
            }
        }

        private static string DecodeUtf8(byte[] data)
        {
            return new UTF8Encoding(false, true).GetString(data);
        }

        private static void WriteAtomic(string path, byte[] data)
        {
            string tmp = path + ".tmp-" + Guid.NewGuid().ToString("N");
            try
            {
                using (FileStream fs = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    fs.Write(data, 0, data.Length);
                    fs.Flush(true);
                }
                ReplaceFile(tmp, path);
            }
            finally
            {
                TryDelete(tmp);
            }
        }

        private static void ReplaceFile(string tmp, string target)
        {
            if (File.Exists(target)) File.Replace(tmp, target, null, true);
            else File.Move(tmp, target);
        }

        private static byte[] Sha256File(string path)
        {
            using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (SHA256 sha = SHA256.Create())
            {
                return sha.ComputeHash(fs);
            }
        }

        private static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); }
            catch (Exception) { }
        }

        private static void RestrictDirectory(string path)
        {
            SecurityIdentifier user = CurrentUser();
            DirectorySecurity sec = new DirectorySecurity();
            sec.SetAccessRuleProtection(true, false);
            sec.AddAccessRule(new FileSystemAccessRule(
                user,
                FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None,
                AccessControlType.Allow));
            new DirectoryInfo(path).SetAccessControl(sec);
        }

        private static void RestrictFile(string path)
        {
            SecurityIdentifier user = CurrentUser();
            FileSecurity sec = new FileSecurity();
            sec.SetAccessRuleProtection(true, false);
            sec.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, AccessControlType.Allow));
            new FileInfo(path).SetAccessControl(sec);
        }

        private static SecurityIdentifier CurrentUser()
        {
            using (WindowsIdentity id = WindowsIdentity.GetCurrent())
            {
                if (id.User == null) throw new MvException("Could not determine the current Windows user.");
                return id.User;
            }
        }
    }
}
