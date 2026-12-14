// Rhine Music — 迷你播放器窗口（随主窗口自动出现/隐藏）
// C# 5 兼容

using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Text.RegularExpressions;
using System.Windows.Forms;

sealed partial class MiniPlayer : Form
{
    public const int MiniWidth = 372;
    public const int MiniHeight = 128;
    const int TabWidth = 20;
    const int TabHeight = 72;
    const int TabMargin = 24;
    const int CornerRadius = 16;

    public event Action<string, double> CommandRequested;
    /// 参数为 true 表示已收起成竖条。
    public event Action<bool> CollapseChanged;
    public bool IsCollapsed { get { return collapsed; } }

    readonly Panel cover = new Panel();
    readonly Label title = new Label();
    readonly Label artist = new Label();
    readonly Label time = new Label();
    readonly Label playButton = new Label();
    readonly Label prevButton = new Label();
    readonly Label nextButton = new Label();
    readonly Label closeButton = new Label();
    readonly Label arrow = new Label();
    readonly Panel progressTrack = new Panel();
    readonly ToolTip tips = new ToolTip();
    bool seeking, placeholder;
    double duration, position;
    Color progressColor, accent;
    string trackId = "";

    Image coverImage;
    Point dragOffset;
    bool dragging;
    bool collapsed;
    bool optimisticPlaying;
    DateTime optimisticUntil = DateTime.MinValue;
    Rectangle expandedBounds = Rectangle.Empty;

    System.Windows.Forms.Timer fadeTimer;
    double fadeTarget = 1;
    Action fadeDone;

    protected override bool ShowWithoutActivation { get { return true; } }

    public MiniPlayer()
    {
        FormBorderStyle = FormBorderStyle.None;
        TopMost = true;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(239, 237, 231);
        ClientSize = new Size(MiniWidth, MiniHeight);
        var area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - MiniWidth - 28, area.Bottom - MiniHeight - 28);
        DoubleBuffered = true;

        cover.Bounds = new Rectangle(24, 22, 84, 84);
        using (var path = new GraphicsPath())
        {
            path.AddArc(0, 0, 18, 18, 180, 90);
            path.AddArc(66, 0, 18, 18, 270, 90);
            path.AddArc(66, 66, 18, 18, 0, 90);
            path.AddArc(0, 66, 18, 18, 90, 90);
            path.CloseFigure();
            cover.Region = new Region(path);
        }
        tips.SetToolTip(cover, "双击返回主窗口");
        tips.SetToolTip(closeButton, "隐藏到托盘");
        tips.SetToolTip(prevButton, "上一首");
        tips.SetToolTip(nextButton, "下一首");
        tips.SetToolTip(playButton, "播放 / 暂停");
        tips.SetToolTip(progressTrack, "点击或拖动调整播放进度");
        title.UseMnemonic = artist.UseMnemonic = false;
        cover.BackColor = Color.FromArgb(228, 225, 217);
        cover.Paint += PaintCover;
        Controls.Add(cover);

        title.AutoSize = false;
        title.Bounds = new Rectangle(122, 15, 210, 23);
        title.Font = new Font("Microsoft YaHei", 10.5f, FontStyle.Bold);
        title.ForeColor = Color.FromArgb(23, 22, 20);
        title.AutoEllipsis = true;
        Controls.Add(title);

        artist.AutoSize = false;
        artist.Bounds = new Rectangle(122, 39, 221, 19);
        artist.Font = new Font("Microsoft YaHei", 8.5f);
        artist.ForeColor = Color.FromArgb(116, 120, 111);
        artist.AutoEllipsis = true;
        Controls.Add(artist);

        progressTrack.Bounds = new Rectangle(125, 59, 216, 18);
        progressTrack.Paint += DrawProgress;
        progressTrack.MouseDown += (s, e) =>
        {
            if (e.Button != MouseButtons.Left || duration <= 0) return;
            seeking = true;
            progressTrack.Capture = true;
            PreviewSeek(e.X);
        };
        progressTrack.MouseMove += (s, e) => { if (seeking) PreviewSeek(e.X); };
        progressTrack.MouseUp += (s, e) =>
        {
            if (!seeking || e.Button != MouseButtons.Left) return;
            PreviewSeek(e.X);
            seeking = false;
            progressTrack.Capture = false;
            Send("seek", position);
        };
        progressTrack.MouseCaptureChanged += (s, e) =>
        {
            if (!progressTrack.Capture) seeking = false;
        };
        Controls.Add(progressTrack);

        time.AutoSize = false;
        time.Bounds = new Rectangle(122, 87, 118, 19);
        time.Font = new Font("Consolas", 8.5f);
        time.ForeColor = Color.FromArgb(116, 120, 111);
        Controls.Add(time);

        prevButton.Bounds = new Rectangle(241, 80, 32, 32);
        playButton.Bounds = new Rectangle(275, 79, 34, 34);
        nextButton.Bounds = new Rectangle(311, 80, 32, 32);
        foreach (var button in new Label[] { prevButton, playButton, nextButton })
        {
            button.Paint += DrawTransport;
            button.MouseEnter += (s, e) => ((Label)s).Invalidate();
            button.MouseLeave += (s, e) => ((Label)s).Invalidate();
            button.ForeColor = Color.FromArgb(23, 22, 20);
            button.TextAlign = ContentAlignment.MiddleCenter;
            button.Cursor = Cursors.Hand;
            button.Click += OnControlClick;
            Controls.Add(button);
        }

        closeButton.Text = "×";
        closeButton.Bounds = new Rectangle(MiniWidth - 28, 4, 22, 22);
        closeButton.Font = new Font("Microsoft YaHei", 11f);
        closeButton.ForeColor = Color.FromArgb(116, 120, 111);
        closeButton.TextAlign = ContentAlignment.MiddleCenter;
        closeButton.Cursor = Cursors.Hand;
        closeButton.Click += (s, e) => { Dismissed = true; FadeOut(); };
        Controls.Add(closeButton);

        arrow.Text = "›";
        arrow.Bounds = new Rectangle(2, 52, 18, 24);
        arrow.Font = new Font("Microsoft YaHei", 12f, FontStyle.Bold);
        arrow.ForeColor = Color.FromArgb(116, 120, 111);
        arrow.TextAlign = ContentAlignment.MiddleCenter;
        arrow.Cursor = Cursors.Hand;
        arrow.Click += (s, e) => SetCollapsed(!collapsed);
        tips.SetToolTip(arrow, "展开 / 收起迷你播放器");
        Controls.Add(arrow);

        foreach (Control control in new Control[] { this, cover, title, artist, time })
        {
            control.MouseDown += OnDragStart;
            control.MouseMove += OnDragMove;
            control.MouseUp += OnDragEnd;
            control.DoubleClick += (s, e) => Send("focus", double.NaN);
        }
    }

    bool darkTheme;

    /// 跟随主窗口的晨雾 / 月影主题（收起成竖条时保持原来的米色，更显眼）。
    public void ApplyTheme(bool dark)
    {
        if (InvokeRequired) { BeginInvoke(new Action<bool>(ApplyTheme), dark); return; }
        darkTheme = dark;
        ApplySurface();
    }

    /// 按“是否收起 + 主题”决定配色；竖条始终用原来的米色，夜间箭头改白色。
    void ApplySurface()
    {
        bool dark = darkTheme;
        bool tab = collapsed;
        Color surface = tab
            ? Color.FromArgb(239, 237, 231)
            : dark ? Color.FromArgb(22, 34, 52) : Color.FromArgb(239, 237, 231);
        Color ink = dark ? Color.FromArgb(233, 238, 242) : Color.FromArgb(23, 22, 20);
        Color mute = dark ? Color.FromArgb(147, 163, 181) : Color.FromArgb(116, 120, 111);
        Color track = dark ? Color.FromArgb(42, 58, 78) : Color.FromArgb(214, 211, 203);
        Color fill = dark ? Color.FromArgb(230, 168, 108) : Color.FromArgb(181, 104, 52);
        Color coverTint = dark ? Color.FromArgb(32, 46, 66) : Color.FromArgb(228, 225, 217);
        BackColor = surface;
        arrow.BackColor = surface;
        title.ForeColor = ink;
        artist.ForeColor = mute;
        time.ForeColor = mute;
        progressTrack.BackColor = surface;
        progressColor = track;
        accent = fill;
        if (placeholder) SetCover(null);
        cover.BackColor = coverTint;
        foreach (Label button in new Label[] { prevButton, playButton, nextButton }) button.ForeColor = ink;
        closeButton.ForeColor = mute;
        // 展开的卡片：夜晚箭头与播放键同色（白），否则太暗看不清；
        // 收起的竖条是米色底，箭头保持原来的灰。
        arrow.ForeColor = tab ? Color.FromArgb(116, 120, 111) : dark ? ink : mute;
        Invalidate(true);
    }

    public bool Dismissed { get; set; }

    void NotifyCollapsed(bool value)
    {
        var handler = CollapseChanged;
        if (handler != null) handler(value);
    }

    public double TargetOpacity { get { return collapsed ? 0.5 : 1; } }

    void Send(string action, double value)
    {
        var handler = CommandRequested;
        if (handler != null) handler(action, value);
    }

    void OnControlClick(object sender, EventArgs e)
    {
        if (sender == playButton)
        {
            // 先把图标翻过来，等页面状态回来再校正：点击反馈不该等一次往返
            optimisticPlaying = !optimisticPlaying;
            optimisticUntil = DateTime.Now.AddMilliseconds(900);
            playButton.Invalidate();
            Send("toggle", double.NaN);
        }
        else if (sender == prevButton) Send("previous", double.NaN);
        else if (sender == nextButton) Send("next", double.NaN);
    }

    void OnDragStart(object sender, MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        if (collapsed) { SetCollapsed(false); return; }
        var local = PointToClient(Cursor.Position);
        if (local.X < 22 && local.Y > 40 && local.Y < 92) { SetCollapsed(true); return; }
        dragging = true;
        var screenPoint = ((Control)sender).PointToScreen(e.Location);
        dragOffset = new Point(screenPoint.X - Left, screenPoint.Y - Top);
    }

    void OnDragMove(object sender, MouseEventArgs e)
    {
        if (!dragging) return;
        var point = Cursor.Position;
        var area = Screen.FromPoint(point).WorkingArea;
        int nextLeft = Math.Max(area.Left, Math.Min(point.X - dragOffset.X, area.Right - Width));
        int nextTop = Math.Max(area.Top, Math.Min(point.Y - dragOffset.Y, area.Bottom - Height));
        Left = nextLeft;
        Top = nextTop;
    }

    void OnDragEnd(object sender, MouseEventArgs e) { dragging = false; }

    void PaintCover(object sender, PaintEventArgs e)
    {
        if (coverImage == null) return;
        e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        e.Graphics.DrawImage(coverImage, new Rectangle(0, 0, cover.Width, cover.Height));
    }

    /// 接收网页转好的位图（PNG），WebP 也能显示。
    public void SetCover(Image image)
    {
        if (InvokeRequired) { BeginInvoke(new Action<Image>(SetCover), image); return; }
        placeholder = image == null;
        var old = coverImage;
        coverImage = placeholder ? MakePlaceholderCover(coverTitle, coverArtist) : new Bitmap(image);
        if (old != null) old.Dispose();
        cover.Invalidate();
    }

    string coverTitle = "";
    string coverArtist = "";

    void DrawTransport(object sender, PaintEventArgs e)
    {
        var button = (Label)sender;
        bool main = button == playButton;
        bool hover = button.ClientRectangle.Contains(button.PointToClient(Cursor.Position));
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TranslateTransform(button.Width / 2f, button.Height / 2f);
        if (main || hover)
        {
            using (var disk = new SolidBrush(main ? accent : progressColor))
                g.FillEllipse(disk, -15, -15, 30, 30);
        }
        using (var ink = new SolidBrush(main ? BackColor : button.ForeColor))
        {
            if (main && optimisticPlaying)
            {
                g.FillRectangle(ink, -5, -6, 3, 12);
                g.FillRectangle(ink, 2, -6, 3, 12);
                return;
            }
            if (button == prevButton) g.ScaleTransform(-1, 1);
            if (!main)
            {
                g.FillRectangle(ink, 4, -6, 2, 12);
                g.TranslateTransform(-2, 0);
            }
            g.FillPolygon(ink, new Point[] { new Point(-4,-6), new Point(6,0), new Point(-4,6) });
        }
    }

    void PreviewSeek(int x)
    {
        position = duration * Math.Min(1, Math.Max(0, (x - 4.0) / (progressTrack.Width - 8)));
        UpdateProgress();
    }

    void UpdateProgress()
    {
        time.Text = FormatTime(position) + " / " + FormatTime(duration);
        progressTrack.Invalidate();
    }

    void DrawProgress(object sender, PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        int y = progressTrack.Height / 2, width = progressTrack.Width - 8;
        float x = duration > 0 ? (float)(width * Math.Min(1, Math.Max(0, position / duration))) : 0;
        using (var track = new Pen(progressColor, 3)) g.DrawLine(track, 4, y, 4 + width, y);
        if (duration <= 0) return;
        using (var line = new Pen(accent, 3)) g.DrawLine(line, 4, y, 4 + x, y);
        using (var dot = new SolidBrush(accent)) g.FillEllipse(dot, x, y - 4, 8, 8);
    }

    public void Apply(string json)
    {
        if (InvokeRequired) { BeginInvoke(new Action(() => Apply(json))); return; }
        string nextTitle = Field(json, "title");
        string nextArtist = Field(json, "artist");
        string nextId = Field(json, "trackId");
        bool changed = trackId != nextId;
        trackId = nextId;
        double nextDuration = Number(json, "duration");
        if (changed || (seeking && nextDuration <= 0))
        {
            seeking = false;
            progressTrack.Capture = false;
            optimisticUntil = DateTime.MinValue;
        }
        title.Text = nextTitle.Length == 0 ? "Rhine Music" : nextTitle;
        artist.Text = nextArtist.Length == 0 ? "双击封面返回主窗口" : nextArtist;
        if (DateTime.Now > optimisticUntil) optimisticPlaying = json.IndexOf("\"playing\":true") >= 0;
        playButton.Invalidate();
        if (!seeking)
        {
            position = Number(json, "position");
            duration = nextDuration;
            progressTrack.Cursor = duration > 0 ? Cursors.Hand : Cursors.Default;
            UpdateProgress();
        }
        bool refresh = coverImage == null || (placeholder && coverTitle != nextTitle);
        coverTitle = nextTitle;
        coverArtist = nextArtist;
        if (refresh) SetCover(null);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (fadeTimer != null) fadeTimer.Dispose();
            if (collapseTimer != null) collapseTimer.Dispose();
            if (coverImage != null) { coverImage.Dispose(); coverImage = null; }
            tips.Dispose();
        }
        base.Dispose(disposing);
    }

    Bitmap MakePlaceholderCover(string title, string artist)
    {
        int size = 160;
        var bitmap = new Bitmap(size, size);
        using (Graphics graphics = Graphics.FromImage(bitmap))
        {
            graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            Color background = darkTheme ? Color.FromArgb(32, 46, 66) : Color.FromArgb(228, 225, 217);
            Color ink = darkTheme ? Color.FromArgb(230, 168, 108) : Color.FromArgb(140, 82, 44);
            graphics.Clear(background);
            string glyph = string.IsNullOrEmpty(title) ? "♪" : System.Globalization.StringInfo.GetNextTextElement(title);
            using (var font = new Font("Songti SC", 64f, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var brush = new SolidBrush(ink))
            using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            {
                graphics.DrawString(glyph, font, brush, new RectangleF(0, -6, size, size), format);
            }
        }
        return bitmap;
    }

    public static string Field(string json, string key)
    {
        var match = Regex.Match(json, "\"" + key + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        return match.Success ? Regex.Unescape(match.Groups[1].Value) : "";
    }

    static double Number(string json, string key)
    {
        var match = Regex.Match(json, "\"" + key + "\"\\s*:\\s*(-?[0-9.eE+]+)");
        double value;
        return match.Success && double.TryParse(match.Groups[1].Value,
            System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out value) ? value : 0;
    }

    static string FormatTime(double seconds)
    {
        if (seconds <= 0) return "0:00";
        int total = (int)Math.Round(seconds);
        return (total / 60) + ":" + (total % 60).ToString("00");
    }

    // ---------------------------------------------------------------- 折叠
    System.Windows.Forms.Timer collapseTimer;
    Rectangle animFrom, animTo;
    double animFromOpacity, animToOpacity;
    int animStep;
    bool animating;
    Action animDone;
    const int AnimSteps = 12;

    void AnimateBounds(Rectangle target, double targetOpacity, Action done)
    {
        if (collapseTimer == null)
        {
            collapseTimer = new System.Windows.Forms.Timer();
            collapseTimer.Interval = 16;
            collapseTimer.Tick += (s, e) => StepCollapse();
        }
        animFrom = Bounds;
        animTo = target;
        animFromOpacity = Opacity;
        animToOpacity = targetOpacity;
        animStep = 0;
        animDone = done;
        animating = true;
        Region old = Region;
        Region = null;
        if (old != null) old.Dispose();
        collapseTimer.Start();
    }

    void StepCollapse()
    {
        animStep++;
        double progress = Math.Min(1.0, (double)animStep / AnimSteps);
        double eased = 1 - Math.Pow(1 - progress, 3);
        int x = (int)Math.Round(animFrom.X + (animTo.X - animFrom.X) * eased);
        int y = (int)Math.Round(animFrom.Y + (animTo.Y - animFrom.Y) * eased);
        int width = Math.Max(1, (int)Math.Round(animFrom.Width + (animTo.Width - animFrom.Width) * eased));
        int height = Math.Max(1, (int)Math.Round(animFrom.Height + (animTo.Height - animFrom.Height) * eased));
        Bounds = new Rectangle(x, y, width, height);
        Opacity = animFromOpacity + (animToOpacity - animFromOpacity) * eased;
        if (progress < 1.0) return;
        collapseTimer.Stop();
        animating = false;
        Bounds = animTo;
        Opacity = animToOpacity;
        ApplyRoundedRegion();
        var done = animDone;
        animDone = null;
        if (done != null) done();
    }

    /// 直接把窗口摆成右下角竖条（不播放动画），用于"主窗口失焦"时。
    public void ShowCollapsed()
    {
        if (InvokeRequired) { BeginInvoke(new Action(ShowCollapsed)); return; }
        collapsed = true;
        expandedBounds = Rectangle.Empty;
        NotifyCollapsed(true);
        // 竖条在晨雾/月影下完全一致：原来的米色半透明，箭头沿用原来的灰。
        ApplySurface();
        var area = Screen.FromControl(this).WorkingArea;
        foreach (Control control in Controls)
        {
            if (control != arrow) control.Visible = false;
        }
        arrow.Text = "‹";
        arrow.Bounds = new Rectangle(0, 0, TabWidth, TabHeight);
        Bounds = new Rectangle(area.Right - TabWidth, area.Bottom - TabHeight - TabMargin, TabWidth, TabHeight);
        ApplyRoundedRegion();
        if (!Visible)
        {
            Opacity = 0.5;
            Show();
        }
        Opacity = 0.5;
        BringToFront();
    }

    /// 回到"展开卡片"的初始状态（隐藏状态下调用，下一次显示就是完整卡片）。
    public void ResetExpanded()
    {
        if (InvokeRequired) { BeginInvoke(new Action(ResetExpanded)); return; }
        if (!collapsed) return;
        collapsed = false;
        ApplySurface();
        NotifyCollapsed(false);
        var area = Screen.FromControl(this).WorkingArea;
        arrow.Text = "›";
        arrow.Bounds = new Rectangle(2, 52, 18, 24);
        foreach (Control control in Controls) control.Visible = true;
        Bounds = expandedBounds == Rectangle.Empty
            ? new Rectangle(area.Right - MiniWidth - 28, area.Bottom - MiniHeight - 28, MiniWidth, MiniHeight)
            : expandedBounds;
        ApplyRoundedRegion();
        Opacity = 1;
    }

    void SetCollapsed(bool value)
    {
        if (collapsed == value || animating) return;
        collapsed = value;
        NotifyCollapsed(value);
        ApplySurface();
        var area = Screen.FromControl(this).WorkingArea;
        if (collapsed)
        {
            expandedBounds = Bounds;
            var target = new Rectangle(area.Right - TabWidth, area.Bottom - TabHeight - TabMargin, TabWidth, TabHeight);
            AnimateBounds(target, 0.5, () =>
            {
                foreach (Control control in Controls)
                {
                    if (control != arrow) control.Visible = false;
                }
                arrow.Text = "‹";
                arrow.Bounds = new Rectangle(0, 0, TabWidth, TabHeight);
            });
        }
        else
        {
            if (expandedBounds == Rectangle.Empty)
                expandedBounds = new Rectangle(area.Right - MiniWidth - 28, area.Bottom - MiniHeight - 28, MiniWidth, MiniHeight);
            arrow.Text = "›";
            arrow.Bounds = new Rectangle(2, 52, 18, 24);
            foreach (Control control in Controls) control.Visible = true;
            AnimateBounds(expandedBounds, 1, null);
        }
    }

    // ---------------------------------------------------------------- 圆角
    void ApplyRoundedRegion()
    {
        int radius = collapsed ? Math.Min(7, Math.Min(Width, Height) / 2) : CornerRadius;
        if (radius <= 0) return;
        using (var path = new GraphicsPath())
        {
            int diameter = radius * 2;
            path.AddArc(0, 0, diameter, diameter, 180, 90);
            path.AddArc(Width - diameter, 0, diameter, diameter, 270, 90);
            path.AddArc(Width - diameter, Height - diameter, diameter, diameter, 0, 90);
            path.AddArc(0, Height - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            Region old = Region;
            Region = new Region(path);
            if (old != null) old.Dispose();
        }
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (!animating) ApplyRoundedRegion();
    }

    // ---------------------------------------------------------------- 淡入淡出
    void EnsureFadeTimer()
    {
        if (fadeTimer != null) return;
        fadeTimer = new System.Windows.Forms.Timer();
        fadeTimer.Interval = 16;
        fadeTimer.Tick += (s, e) =>
        {
            double step = 0.12;
            if (Math.Abs(Opacity - fadeTarget) <= step)
            {
                Opacity = fadeTarget;
                fadeTimer.Stop();
                var done = fadeDone;
                fadeDone = null;
                if (done != null) done();
                return;
            }
            Opacity += Opacity < fadeTarget ? step : -step;
        };
    }

    void FadeTo(double target, Action done)
    {
        EnsureFadeTimer();
        fadeTarget = target;
        fadeDone = done;
        fadeTimer.Start();
    }

    public void FadeIn()
    {
        var unused = Handle;
        // 每次隐藏后都要重新 Show()，否则只是改了隐藏窗口的透明度。
        if (!Visible)
        {
            Opacity = 0;
            Show();
        }
        BringToFront();
        ApplyRoundedRegion();
        FadeTo(TargetOpacity, null);
    }

    public void FadeOut()
    {
        if (!Visible) return;
        FadeTo(0, () => Hide());
    }

}
