using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace ModelVoyage
{
    /// <summary>Calm, light Windows setup window. Read-only status client, one accent action, no decorative chrome.</summary>
    public sealed class Gui : Form
    {
        private static readonly Color Paper = Color.FromArgb(250, 250, 248);
        private static readonly Color Ink = Color.FromArgb(17, 22, 19);
        private static readonly Color Muted = Color.FromArgb(94, 102, 96);
        private static readonly Color Hairline = Color.FromArgb(220, 221, 214);
        private static readonly Color Accent = Color.FromArgb(24, 92, 74);
        private static readonly Color AccentHover = Color.FromArgb(18, 74, 59);
        private static readonly Color AccentPressed = Color.FromArgb(14, 60, 48);
        private static readonly Color ErrorInk = Color.FromArgb(138, 44, 30);
        private static readonly Color White = Color.White;
        private static readonly Color DisabledFill = Color.FromArgb(239, 239, 234);
        private static readonly Color DisabledText = Color.FromArgb(145, 150, 143);

        private readonly Store _store;
        private LauncherConfig _config;
        private float _scale = 1f;
        private bool _busy;
        private bool _vscodeAvailable;
        private string _statusText = "";
        private bool _statusIsError;

        private TextBox _originBox;
        private TextBox _keyBox;
        private FlatButton _testButton;
        private FlatButton _installButton;
        private FlatButton _copyT3ExeButton;
        private FlatButton _copyT3ArgButton;
        private FlatButton _copyVscodeButton;
        private FlatButton _addVscodeButton;
        private FlatButton _codingButton;

        private Font _titleFont;
        private Font _subtitleFont;
        private Font _sectionFont;
        private Font _bodyFont;
        private Font _labelFont;
        private Font _hintFont;
        private Font _fieldFont;
        private Font _buttonFont;
        private Font _monoFont;
        private Font _footerFont;

        public Gui()
        {
            _store = new Store();
            Text = "Agent Team Launcher";
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Paper;
            ForeColor = Ink;
            DoubleBuffered = true;
            try
            {
                _config = _store.LoadConfig();
                if (_config == null) _statusText = "";
            }
            catch (MvException ex)
            {
                _config = null;
                _statusText = "Saved configuration is unreadable. Install again to replace it. (" + ex.Message + ")";
                _statusIsError = true;
            }
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            using (Graphics g = CreateGraphics())
            {
                _scale = g.DpiX / 96f;
                if (_scale < 1f) _scale = 1f;
            }
            ClientSize = new Size(S(900), S(624));
            BuildFonts();
            BuildControls();
            PositionControls();
            if (_config != null) _originBox.Text = _config.Origin;
            _vscodeAvailable = VsCodeCli.Find() != null;
            UpdateControlStates();
        }

        private int S(float logical)
        {
            return (int)Math.Round(logical * _scale);
        }

        private void BuildFonts()
        {
            _titleFont = new Font("Segoe UI", 24f, FontStyle.Bold, GraphicsUnit.Point);
            _subtitleFont = new Font("Segoe UI", 11f, FontStyle.Regular, GraphicsUnit.Point);
            _sectionFont = new Font("Segoe UI", 12f, FontStyle.Bold, GraphicsUnit.Point);
            _bodyFont = new Font("Segoe UI", 10f, FontStyle.Regular, GraphicsUnit.Point);
            _labelFont = new Font("Segoe UI", 9f, FontStyle.Regular, GraphicsUnit.Point);
            _hintFont = new Font("Segoe UI", 8.25f, FontStyle.Regular, GraphicsUnit.Point);
            _fieldFont = new Font("Segoe UI", 10f, FontStyle.Regular, GraphicsUnit.Point);
            _buttonFont = new Font("Segoe UI", 9.5f, FontStyle.Regular, GraphicsUnit.Point);
            _monoFont = new Font("Consolas", 8.5f, FontStyle.Regular, GraphicsUnit.Point);
            _footerFont = new Font("Segoe UI", 8.25f, FontStyle.Regular, GraphicsUnit.Point);
        }

        private void BuildControls()
        {
            _originBox = new TextBox();
            _originBox.BorderStyle = BorderStyle.FixedSingle;
            _originBox.BackColor = White;
            _originBox.ForeColor = Ink;
            _originBox.Font = _fieldFont;
            _originBox.AutoSize = false;
            _originBox.MaxLength = 512;
            Controls.Add(_originBox);

            _keyBox = new TextBox();
            _keyBox.BorderStyle = BorderStyle.FixedSingle;
            _keyBox.BackColor = White;
            _keyBox.ForeColor = Ink;
            _keyBox.Font = _fieldFont;
            _keyBox.AutoSize = false;
            _keyBox.MaxLength = 512;
            _keyBox.UseSystemPasswordChar = true;
            Controls.Add(_keyBox);

            _testButton = MakeButton("Test connection", false);
            _testButton.Click += delegate { OnTestClicked(); };
            Controls.Add(_testButton);

            _installButton = MakeButton("Install", true);
            _installButton.Click += delegate { OnInstallClicked(); };
            Controls.Add(_installButton);
            AcceptButton = _installButton;

            _copyT3ExeButton = MakeButton("Copy", false);
            _copyT3ExeButton.Click += delegate { CopyValue("T3 Code executable", _store.LauncherPath); };
            Controls.Add(_copyT3ExeButton);

            _copyT3ArgButton = MakeButton("Copy", false);
            _copyT3ArgButton.Click += delegate { CopyValue("T3 Code argument", "acp"); };
            Controls.Add(_copyT3ArgButton);

            _codingButton = MakeButton("Copy coding profile", false);
            _codingButton.Click += delegate {
                try { CopyValue("AI Operations coding profile", Json.Pretty(Profiles.CodingBridge())); }
                catch (MvException ex) { MessageBox.Show(ex.Message, "Coding bridge", MessageBoxButtons.OK, MessageBoxIcon.Information); }
            };
            Controls.Add(_codingButton);

            _copyVscodeButton = MakeButton("Copy JSON", false);
            _copyVscodeButton.Click += delegate { CopyValue("VS Code MCP fragment", Json.Stringify(Profiles.Build(_store.LauncherPath)["vscode"])); };
            Controls.Add(_copyVscodeButton);

            _addVscodeButton = MakeButton("Add with VS Code CLI", false);
            _addVscodeButton.Click += delegate { OnAddVsCodeClicked(); };
            Controls.Add(_addVscodeButton);


            ToolTip tips = new ToolTip();
            tips.SetToolTip(_originBox, "Trusted HTTPS portal origin, for example https://portal.example.org");
            tips.SetToolTip(_keyBox, "Personal API key starting with mv_. Stored with Windows DPAPI for this user.");
            tips.SetToolTip(_addVscodeButton, "Explicitly runs: code --add-mcp with the modelVoyage stdio entry.");
        }

        private FlatButton MakeButton(string text, bool primary)
        {
            FlatButton b = new FlatButton();
            b.Text = text;
            b.Font = _buttonFont;
            b.BaseColor = primary ? Accent : White;
            b.HoverColor = primary ? AccentHover : Color.FromArgb(242, 242, 237);
            b.PressedColor = primary ? AccentPressed : Color.FromArgb(232, 233, 227);
            b.BorderColor = primary ? Accent : Color.FromArgb(198, 201, 193);
            b.TextColor = primary ? White : Ink;
            return b;
        }

        private void PositionControls()
        {
            _originBox.Bounds = new Rectangle(S(36), S(170), S(372), S(32));
            _keyBox.Bounds = new Rectangle(S(36), S(248), S(372), S(32));
            _testButton.Bounds = new Rectangle(S(36), S(320), S(138), S(36));
            _installButton.Bounds = new Rectangle(S(290), S(320), S(118), S(36));
            _copyT3ExeButton.Bounds = new Rectangle(S(812), S(232), S(52), S(26));
            _copyT3ArgButton.Bounds = new Rectangle(S(812), S(272), S(52), S(26));
            _codingButton.Bounds = new Rectangle(S(440), S(484), S(190), S(32));
            _copyVscodeButton.Bounds = new Rectangle(S(440), S(376), S(132), S(32));
            _addVscodeButton.Bounds = new Rectangle(S(580), S(376), S(184), S(32));
            _copyT3ExeButton.Font = new Font(_buttonFont.FontFamily, 8.25f);
            _copyT3ArgButton.Font = _copyT3ExeButton.Font;
        }

        private void UpdateControlStates()
        {
            bool ready = !_busy;
            _codingButton.Enabled = ready;
            _testButton.Enabled = ready;
            _installButton.Enabled = ready;
            bool configured = _config != null && !_busy;
            _copyT3ExeButton.Enabled = configured;
            _copyT3ArgButton.Enabled = configured;
            _copyVscodeButton.Enabled = configured;
            _addVscodeButton.Enabled = configured && _vscodeAvailable;
            _originBox.Enabled = ready;
            _keyBox.Enabled = ready;
        }

        private void SetStatus(string text, bool isError)
        {
            _statusText = text ?? "";
            _statusIsError = isError;
            Invalidate(new Rectangle(S(30), S(364), S(390), S(108)));
        }

        private void SetBusy(bool busy, string message)
        {
            _busy = busy;
            if (message != null) SetStatus(message, false);
            UpdateControlStates();
            Invalidate();
        }

        private void CopyValue(string label, string value)
        {
            try
            {
                Clipboard.SetText(value);
                SetStatus("Copied " + label + " to the clipboard.", false);
            }
            catch (Exception)
            {
                SetStatus("The clipboard is unavailable. Copy the value from the screen instead.", true);
            }
        }

        private string EnteredKeyOrSaved()
        {
            string raw = _keyBox.Text.Trim();
            if (raw.Length > 0) return ApiKeyPolicy.NormalizeAndValidate(raw);
            if (_store.SecretExists) return _store.ReadSecret();
            throw new MvException("Enter the personal API key.");
        }

        private void OnTestClicked()
        {
            if (_busy) return;
            string originRaw = _originBox.Text.Trim();
            string keyRaw = _keyBox.Text.Trim();
            SetBusy(true, "Testing the portal connection...");
            ThreadPool.QueueUserWorkItem(delegate
            {
                string error = null;
                ApiResult me = null;
                try
                {
                    string origin = OriginPolicy.Normalize(originRaw);
                    string key = keyRaw.Length > 0 ? ApiKeyPolicy.NormalizeAndValidate(keyRaw) : _store.ReadSecret();
                    me = ApiClient.GetMe(origin, key);
                }
                catch (MvException ex) { error = ex.Message; }
                catch (Exception) { error = "Unexpected error while testing the connection."; }
                PostToUi(delegate
                {
                    if (error != null) { SetBusy(false, null); SetStatus("Connection failed: " + error, true); return; }
                    string email = Json.GetString(me.Data, "email");
                    string summary = "Connection OK. Signed in as " + (string.IsNullOrEmpty(email) ? "your account" : email) + ".";
                    SetBusy(false, null);
                    SetStatus(summary, false);
                });
            });
        }

        private void OnInstallClicked()
        {
            if (_busy) return;
            string originRaw = _originBox.Text.Trim();
            string keyRaw = _keyBox.Text.Trim();
            if (originRaw.Length == 0) { SetStatus("Enter the trusted HTTPS portal origin.", true); _originBox.Focus(); return; }
            if (keyRaw.Length == 0 && !_store.SecretExists) { SetStatus("Enter the personal API key.", true); _keyBox.Focus(); return; }
            SetBusy(true, "Testing the portal connection and installing...");
            ThreadPool.QueueUserWorkItem(delegate
            {
                string error = null;
                ApiResult me = null;
                try
                {
                    string origin = OriginPolicy.Normalize(originRaw);
                    string key = keyRaw.Length > 0 ? ApiKeyPolicy.NormalizeAndValidate(keyRaw) : _store.ReadSecret();
                    me = ApiClient.GetMe(origin, key);
                    _store.SaveInstallation(origin, key);
                }
                catch (MvException ex) { error = ex.Message; }
                catch (Exception) { error = "Unexpected error. Nothing was saved."; }
                PostToUi(delegate
                {
                    if (error != null) { SetBusy(false, null); SetStatus("Install failed: " + error, true); return; }
                    _keyBox.Text = "";
                    try { _config = _store.LoadConfig(); }
                    catch (MvException) { _config = null; }
                    string email = me != null ? Json.GetString(me.Data, "email") : null;
                    _busy = false;
                    UpdateControlStates();
                    SetStatus("Installed for this Windows user" + (string.IsNullOrEmpty(email) ? "." : ". Signed in as " + email + ".") + " Client values are ready on the right.", false);
                    Invalidate();
                });
            });
        }

        private void OnAddVsCodeClicked()
        {
            if (_busy || _config == null) return;
            if (!_vscodeAvailable)
            {
                SetStatus("VS Code CLI (code) was not found. Copy the JSON and add it manually.", true);
                return;
            }
            SetBusy(true, "Running VS Code CLI --add-mcp...");
            ThreadPool.QueueUserWorkItem(delegate
            {
                ExternalRunResult result = VsCodeCli.AddMcp(_store.LauncherPath);
                PostToUi(delegate
                {
                    SetBusy(false, null);
                    if (result.Found && result.ExitCode == 0)
                        SetStatus("VS Code CLI accepted the modelVoyage MCP entry. Restart VS Code to load it.", false);
                    else
                        SetStatus("VS Code CLI could not add the entry (exit " + result.ExitCode + "). Copy the JSON and add it manually.", true);
                });
            });
        }

        private void PostToUi(Action action)
        {
            try
            {
                if (!IsDisposed && IsHandleCreated) BeginInvoke(action);
            }
            catch (Exception) { }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            if (_titleFont == null) return;
            Graphics g = e.Graphics;
            TextFormatFlags left = TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
            TextFormatFlags wrap = TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;

            // Header
            Draw(g, "Agent Team Launcher", _titleFont, Ink, 36, 20, 500, 42, left);
            Draw(g, "Read-only status from your team portal", _subtitleFont, Muted, 36, 64, 600, 22, left);
            Rule(g, 36, 98, 864, 98);

            // Left column: connection and install state
            Draw(g, "Connection", _sectionFont, Ink, 36, 112, 372, 24, left);
            Draw(g, "Portal origin", _labelFont, Muted, 36, 150, 372, 16, left);
            Draw(g, "HTTPS or local SSH tunnel on port 18446", _hintFont, Muted, 36, 205, 372, 16, left);
            Draw(g, "Personal API key", _labelFont, Muted, 36, 228, 372, 16, left);
            Draw(g, "Protected with Windows DPAPI for this user.", _hintFont, Muted, 36, 283, 372, 16, left);
            Draw(g, _store.SecretExists ? "Leave the key blank to keep the saved key." : "The key is never stored in plain text.", _hintFont, Muted, 36, 297, 372, 16, left);

            if (_statusText.Length > 0)
            {
                Draw(g, _statusText, _bodyFont, _statusIsError ? ErrorInk : Ink, 36, 372, 372, 92, wrap);
            }

            Rule(g, 36, 476, 408, 476);
            Draw(g, "Installed state", _labelFont, Muted, 36, 488, 372, 16, left);
            if (_config == null)
            {
                Draw(g, "Not installed for this Windows user yet.", _bodyFont, Ink, 36, 508, 372, 20, left);
                Draw(g, "Enter the portal origin and personal API key, then choose Install.", _hintFont, Muted, 36, 530, 372, 16, left);
            }
            else
            {
                Draw(g, "Installed for this Windows user.", _bodyFont, Ink, 36, 508, 372, 20, left);
                Draw(g, _store.LauncherPath, _monoFont, Ink, 36, 530, 372, 18, TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.SingleLine | TextFormatFlags.PathEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
                Draw(g, "API key protected with Windows DPAPI.", _hintFont, Muted, 36, 550, 372, 16, left);
                Draw(g, "Origin: " + _config.Origin, _hintFont, Muted, 36, 566, 372, 16, TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
            }

            // Right column: client connection values
            Draw(g, "Connect a client", _sectionFont, Ink, 440, 112, 424, 24, left);
            Draw(g, "Copy the values into your own client.", _hintFont, Muted, 440, 142, 424, 16, left);
            Draw(g, "No client configuration is changed silently.", _hintFont, Muted, 440, 157, 424, 16, left);

            Draw(g, "T3 Code read-only status", _bodyFont, Ink, 440, 186, 424, 20, left);
            Draw(g, "Local ACP command values", _hintFont, Muted, 440, 206, 424, 16, left);
            Draw(g, "Executable", _hintFont, Muted, 440, 228, 360, 16, left);
            Draw(g, _store.LauncherPath, _monoFont, Ink, 440, 243, 360, 18, TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.SingleLine | TextFormatFlags.PathEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
            Draw(g, "Argument", _hintFont, Muted, 440, 268, 360, 16, left);
            Draw(g, "acp", _monoFont, Ink, 440, 283, 360, 18, left);
            Draw(g, "Settings, Providers, Add provider, Show more, Local ACP command", _hintFont, Muted, 440, 305, 424, 16, left);
            Rule(g, 440, 326, 864, 326);

            Draw(g, "VS Code", _bodyFont, Ink, 440, 338, 424, 20, left);
            Draw(g, "MCP user configuration. Use the VS Code CLI or copy the JSON.", _hintFont, Muted, 440, 358, 424, 16, left);
            Draw(g, _vscodeAvailable
                ? "Or add the copied JSON via MCP: Open User Configuration."
                : "VS Code CLI not found. Copy the JSON, then use MCP: Open User Configuration.",
                _hintFont, Muted, 440, 416, 424, 16, left);
            Rule(g, 440, 438, 864, 438);

            Draw(g, "T3 Code coding bridge", _bodyFont, Ink, 440, 448, 424, 20, left);
            Draw(g, "Requires a separately installed job bridge and Node on PATH.", _hintFont, Muted, 440, 466, 424, 16, left);
            Draw(g, "Use AI Operations as the provider display name.", _hintFont, Muted, 440, 520, 424, 16, left);


            // Footer
            Draw(g, "Version " + Store.LauncherVersion + "    Read-only. No coding agent, job submission or model access.", _footerFont, Muted, 36, 594, 828, 18, left);
        }

        private void Draw(Graphics g, string text, Font font, Color color, float x, float y, float w, float h, TextFormatFlags flags)
        {
            if (string.IsNullOrEmpty(text)) return;
            TextRenderer.DrawText(g, text, font, new Rectangle(S(x), S(y), S(w), S(h)), color, flags);
        }

        private void Rule(Graphics g, float x1, float y1, float x2, float y2)
        {
            using (SolidBrush b = new SolidBrush(Hairline))
            {
                g.FillRectangle(b, new Rectangle(S(x1), S(y1), S(x2) - S(x1), Math.Max(1, S(1))));
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Font[] fonts = new Font[] { _titleFont, _subtitleFont, _sectionFont, _bodyFont, _labelFont, _hintFont, _fieldFont, _buttonFont, _monoFont, _footerFont };
                for (int i = 0; i < fonts.Length; i++) { if (fonts[i] != null) fonts[i].Dispose(); }
                if (_copyT3ExeButton != null && _copyT3ExeButton.Font != _buttonFont) _copyT3ExeButton.Font.Dispose();
            }
            base.Dispose(disposing);
        }

        private sealed class FlatButton : Button
        {
            private bool _hover;
            private bool _pressed;
            public Color BaseColor;
            public Color HoverColor;
            public Color PressedColor;
            public Color BorderColor;
            public Color TextColor;

            public FlatButton()
            {
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
                FlatStyle = FlatStyle.Flat;
                UseVisualStyleBackColor = false;
                TabStop = true;
                Cursor = Cursors.Hand;
            }

            protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
            protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
            protected override void OnMouseDown(MouseEventArgs e) { _pressed = true; Invalidate(); base.OnMouseDown(e); }
            protected override void OnMouseUp(MouseEventArgs e) { _pressed = false; Invalidate(); base.OnMouseUp(e); }
            protected override void OnEnabledChanged(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnEnabledChanged(e); }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                Color fill;
                Color text;
                Color border;
                if (!Enabled)
                {
                    fill = DisabledFill;
                    text = DisabledText;
                    border = Color.FromArgb(222, 223, 217);
                }
                else
                {
                    fill = _pressed ? PressedColor : (_hover ? HoverColor : BaseColor);
                    text = TextColor;
                    border = BorderColor;
                }
                using (SolidBrush brush = new SolidBrush(fill)) g.FillRectangle(brush, ClientRectangle);
                using (Pen pen = new Pen(border, 1f)) g.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
                TextRenderer.DrawText(g, Text, Font, ClientRectangle, text, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
                if (Focused && Enabled)
                    ControlPaint.DrawFocusRectangle(g, new Rectangle(3, 3, Width - 7, Height - 7), text, fill);
            }
        }
    }
}
