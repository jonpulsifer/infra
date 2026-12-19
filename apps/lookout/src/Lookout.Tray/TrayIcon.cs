using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net.Http;
using System.Windows.Forms;
using System.Windows.Threading;
using Microsoft.Win32;

namespace Lookout.Tray;

public sealed class TrayIcon(PipeClient client) : IDisposable
{
    private const string Settings = @"HKEY_CURRENT_USER\Software\Lookout";
    internal static readonly bool Portable = !string.Equals(Environment.ProcessPath,
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Lookout", "Tray", "Lookout.Tray.exe"),
        StringComparison.OrdinalIgnoreCase);
    internal static readonly Version TrayVersion = new(typeof(TrayIcon).Assembly.GetName().Version!.ToString(3));
    private readonly DispatcherTimer updates = new() { Interval = TimeSpan.FromHours(6) };
    private readonly HttpClient http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(15),
        MaxResponseContentBufferSize = 256 * 1024,
    };
    private bool checking;
    private string? notified;
    private readonly NotifyIcon icon = new() { Visible = true, Text = "Lookout" };
    private readonly Dictionary<(bool Dark, int State), Icon> icons = new();
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(30) };
    private Flyout? flyout;
    private DeckhandHost? deckhand;
    private Toasts? toasts;
    private StatusReport? latest;
    private Overall? shown;
    private bool announced;
    private bool reachable = true;

    public void Start()
    {
        toasts = new Toasts((title, body) => icon.ShowBalloonTip(10_000, title, body, ToolTipIcon.None));
        deckhand = new DeckhandHost(text => icon.ShowBalloonTip(5000, "Deckhand", text, ToolTipIcon.Info),
            () => flyout?.Toggle());
        deckhand.Restore();
        flyout = new Flyout(SendAsync, deckhand, CheckForUpdatesAsync);
        try { notified = Registry.GetValue(Settings, "LastUpdateNotice", null) as string; }
        catch (Exception) { }
        icon.MouseUp += (_, e) =>
        {
            if (e.Button is MouseButtons.Left or MouseButtons.Right) flyout.Toggle(e.Button == MouseButtons.Right);
        };
        icon.Icon = IconFor(null);
        timer.Tick += async (_, _) => await PollAsync();
        timer.Start();
        _ = PollAsync();
        updates.Tick += async (_, _) => await CheckForUpdatesAsync();
        updates.Start();
        _ = CheckForUpdatesAsync();
    }

    private async Task CheckForUpdatesAsync()
    {
        if (checking || flyout is null) return;
        checking = true;
        flyout.ShowUpdate(null);
        try
        {
            var result = await UpdateCheck.FetchAsync(http, TrayVersion, CancellationToken.None);
            if (flyout is null) return;
            flyout.ShowUpdate(result);
            if (!result.ShouldNotify(notified)) return;

            var title = $"Lookout {result.Approved} is available";
            const string body = "Right-click Lookout for update details and release notes.";
            if (Portable) icon.ShowBalloonTip(10_000, title, body, ToolTipIcon.Info);
            else toasts?.Show(title, body);
            notified = result.Approved!.ToString();
            try { Registry.SetValue(Settings, "LastUpdateNotice", notified); }
            catch (Exception) { }
        }
        finally { checking = false; }
    }

    private async Task PollAsync()
    {
        try
        {
            using var service = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\Lookout");
            if (service is null)
            {
                var processes = Process.GetProcesses();
                ProcessSnapshot snapshot;
                try { snapshot = ProcessSnapshot.From(processes.Select(p => p.ProcessName)); }
                finally { foreach (var process in processes) process.Dispose(); }
                icon.Icon = IconFor(null);
                icon.Text = $"Lookout · {snapshot.Summary}";
                flyout?.Update(null, false, snapshot);
                return;
            }
        }
        catch (Exception) { }
        await SendAsync(new PipeRequest(PipeCommand.Status));
    }

    private async Task<bool> SendAsync(PipeRequest request)
    {
        var response = await client.SendAsync(request, CancellationToken.None);
        if (flyout is null) return false;
        var wasReachable = reachable;
        reachable = response is not null;
        latest = response?.Status;
        var now = latest?.Overall;
        if ((!reachable || now is not null) && (now != shown || wasReachable != reachable))
        {
            Notify(now);
            shown = now;
        }
        icon.Icon = IconFor(now);
        var text = !reachable ? "Lookout: service not reachable" : $"Lookout: {latest?.Summary ?? "Starting…"}";
        if (latest?.Paused == true) text += " (paused)";
        icon.Text = text.Length > 127 ? text[..127] : text;
        flyout.Update(latest, reachable);
        return response?.Ok == true;
    }

    private void Notify(Overall? overall)
    {
        var first = !announced;
        announced = true;
        if (first && overall is Overall.Healthy) return;
        var (title, body) = overall switch
        {
            null => ("Lookout service not running", "The tray cannot reach the Lookout service."),
            Overall.Healthy => ("Monitoring healthy", "Every agent is current and answering."),
            Overall.Attention => ("Monitoring needs attention", latest?.Summary ?? ""),
            Overall.Down => ("Monitoring agent down", latest?.Summary ?? ""),
            _ => ("Lookout", ""),
        };
        toasts?.Show(title, body);
    }

    private Icon IconFor(Overall? overall)
    {
        var key = (Theme.TaskbarIsDark, overall is { } o ? (int)o : -1);
        if (icons.TryGetValue(key, out var cached)) return cached;

        var glyph = key.TaskbarIsDark ? System.Drawing.Color.White : System.Drawing.Color.FromArgb(0x1B, 0x1B, 0x1B);
        var badge = StatusColors.For(overall);
        using var bitmap = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bitmap))
        using (var ring = new Pen(glyph, 3.5f))
        using (var fill = new SolidBrush(System.Drawing.Color.FromArgb(badge.R, badge.G, badge.B)))
        using (var edge = new Pen(key.TaskbarIsDark ? System.Drawing.Color.FromArgb(0x20, 0x20, 0x20) : System.Drawing.Color.White, 2))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(System.Drawing.Color.Transparent);
            g.DrawEllipse(ring, 4, 4, 20, 20);
            g.FillEllipse(fill, 17, 17, 13, 13);
            g.DrawEllipse(edge, 17, 17, 13, 13);
        }
        var created = Icon.FromHandle(bitmap.GetHicon());
        icons[key] = created;
        return created;
    }

    public void Dispose()
    {
        timer.Stop();
        updates.Stop();
        http.Dispose();
        deckhand?.Dispose();
        icon.Visible = false;
        icon.Dispose();
        flyout?.Close();
        flyout = null;
        foreach (var i in icons.Values) i.Dispose();
    }
}
