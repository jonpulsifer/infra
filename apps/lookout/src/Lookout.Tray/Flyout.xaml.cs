using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Brush = System.Windows.Media.Brush;
using Color = System.Windows.Media.Color;

namespace Lookout.Tray;

public partial class Flyout : Window
{
    private const string GrafanaBase = "https://grafana.lolwtf.ca/d/windows-desktops";
    private const int Gap = 12;

    private static readonly TimeSpan ClickSlack = TimeSpan.FromMilliseconds(400);

    private readonly Func<PipeRequest, Task<bool>> send;
    private readonly DeckhandHost host;
    private StatusReport? latest;
    private DateTimeOffset hiddenAt = DateTimeOffset.MinValue;
    private bool updating;

    internal Flyout(Func<PipeRequest, Task<bool>> send, DeckhandHost host)
    {
        this.send = send;
        this.host = host;
        InitializeComponent();
        Machine.Text = $"Lookout  ·  {Environment.MachineName}";
        Decks.Items.Add("Follow game");
        foreach (var name in Deckhand.Profile.Names) Decks.Items.Add(name);
        host.Changed += UpdateDeck;
        var preview = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(300) };
        preview.Tick += (_, _) =>
        {
            if (host.Device is not null) UpdateLights();
        };
        Lights.IsVisibleChanged += (_, _) => preview.IsEnabled = Lights.IsVisible;
        UpdateDeck();
        Deactivated += (_, _) =>
        {
            hiddenAt = DateTimeOffset.Now;
            Hide();
        };
        PreviewKeyDown += (_, e) =>
        {
            if (e.Key != System.Windows.Input.Key.Escape || Ports.IsDropDownOpen || Decks.IsDropDownOpen) return;
            e.Handled = true;
            Hide();
        };
        Closing += (_, e) =>
        {
            if (!IsVisible) return;
            e.Cancel = true;
            Hide();
        };
        SizeChanged += (_, _) => Place();
    }

    public void Toggle(bool actions = false)
    {
        if (IsVisible)
        {
            Hide();
            return;
        }
        if (DateTimeOffset.Now - hiddenAt < ClickSlack) return;
        Tabs.SelectedItem = actions ? Actions : Overview;
        UpdateDeck();
        MaxHeight = Math.Max(1, SystemParameters.WorkArea.Height - 2 * Gap);
        Place();
        Show();
        Activate();
        Dress();
        ((System.Windows.Controls.TabItem)Tabs.SelectedItem).Focus();
    }

    public void Update(StatusReport? status, bool reachable, ProcessSnapshot? watch = null)
    {
        latest = status;
        OverallDot.Fill = StatusColors.Brush(status?.Overall);
        ServiceControls.Visibility = reachable ? Visibility.Visible : Visibility.Collapsed;
        StatusButton.IsEnabled = status is not null;
        PauseButton.IsEnabled = status is not null;
        PauseButton.Content = status?.Paused == true ? $"Resume ({status.PausedUntil?.ToLocalTime():HH:mm})" : "Pause for 1 hour";
        if (watch is not null)
        {
            Headline.Text = watch.Summary;
            Subline.Text = "Process watch only. Install the Lookout service for health checks, updates and sync.";
            Components.ItemsSource = watch.Running.Select(name => new ComponentRow(name, StatusColors.Brush(Overall.Healthy), $"{name}.exe", "Running"))
                .Concat(watch.Missing.Select(name => new ComponentRow(name, StatusColors.Brush(null), $"{name}.exe", "Not running"))).ToList();
            Meta.Text = $"Last check {DateTime.Now:HH:mm:ss}";
            return;
        }
        Headline.Text = status?.Overall switch
        {
            null => reachable ? "Waiting for first report" : "Service not reachable",
            Overall.Healthy => "All agents current",
            Overall.Attention => "Needs attention",
            _ => "Monitoring interrupted",
        };
        Subline.Text = status switch
        {
            null => reachable ? "The service is starting." : "Check the Lookout service in Event Viewer.",
            { Components.Count: 0 } => "No component reports. Check the monitoring policy.",
            { Overall: Overall.Healthy } => "All agents are responding.",
            _ => status.Summary,
        };
        Components.ItemsSource = (status?.Components ?? []).Select(c => new ComponentRow(
            c.Component,
            StatusColors.Brush(!c.Healthy ? Overall.Down : c.Current ? Overall.Healthy : Overall.Attention),
            string.Join("\n", c.Problems.Prepend(c.InstalledVersion ?? "Not installed")),
            !c.Healthy ? "Down" : c.Current ? "Current" : "Drifted")).ToList();
        Meta.Text = status is null ? "" : string.Join("  ·  ", MetaParts(status));
    }

    private void UpdateDeck()
    {
        var device = host.Device;
        QuickDeck.Content = DeckShortcut.Content = device?.Summary ?? "Set up Deckhand";
        EnableButton.Content = device is null ? "Enable Deckhand" : "Disable Deckhand";
        QuickUsb.Visibility = DeckControls.Visibility = device is null ? Visibility.Collapsed : Visibility.Visible;
        UpdateLights();
        if (device is null)
        {
            DeckTitle.Text = "Deckhand · Keybow 2040";
            Connection.Text = host.Error ?? "Enable USB and macros for this user. Lookout reuses your saved port and profile.";
            return;
        }
        DeckTitle.Text = $"{device.Deck} · {(device.Pinned ? "Pinned" : "Auto")}";
        Connection.Text = device.Active ? $"Keybow connected · {device.Selected}" : device.Connection;
        UsbButton.Content = QuickUsb.Content = device.Paused ? "Resume USB" : "Pause USB";
        updating = true;
        if (!Decks.IsDropDownOpen) Decks.SelectedItem = device.Pinned ? device.Deck : "Follow game";
        if (!Ports.IsDropDownOpen) PopulatePorts(device, false);
        updating = false;
    }

    private void UpdateLights() => Lights.ItemsSource = host.Device?.Colors.ToList() ?? Enumerable.Repeat("#80808080", 16).ToList();

    private void PopulatePorts(Deckhand.Controller device, bool scan)
    {
        var names = new List<string> { "Disconnect" };
        if (device.Selected != "") names.Add(device.Selected);
        if (scan)
        {
            try { names.AddRange(Deckhand.Controller.Ports()); }
            catch (Exception) { Connection.Text = "Cannot list serial ports."; }
        }
        Ports.ItemsSource = names.Distinct().ToList();
        Ports.SelectedItem = device.Selected == "" ? "Disconnect" : device.Selected;
    }

    private void OnPortsOpened(object sender, EventArgs e)
    {
        if (host.Device is not { } device) return;
        updating = true;
        PopulatePorts(device, true);
        updating = false;
    }

    private void OnPortChanged(object sender, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (!updating && Ports.SelectedItem is string port) host.Device?.SelectPort(port == "Disconnect" ? "" : port);
    }

    private void OnDeckChanged(object sender, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        if (!updating && Decks.SelectedItem is string deck) host.Device?.Change(deck == "Follow game" ? null : deck);
    }

    private void OnDeckhand(object sender, RoutedEventArgs e) => Tabs.SelectedItem = Keys;
    private void OnEnable(object sender, RoutedEventArgs e) => host.Toggle();
    private void OnUsb(object sender, RoutedEventArgs e) => host.Device?.TogglePause();
    private void OnEditor(object sender, RoutedEventArgs e) => host.Device?.OpenEditor();
    private void OnFolder(object sender, RoutedEventArgs e) => host.Device?.OpenFolder();
    private void OnImport(object sender, RoutedEventArgs e)
    {
        Hide();
        host.Device?.Import();
    }
    private void OnExit(object sender, RoutedEventArgs e)
    {
        Hide();
        System.Windows.Application.Current.Shutdown();
    }

    private static IEnumerable<string> MetaParts(StatusReport status)
    {
        yield return status.LastSyncAt is { } at ? $"Synced {Ago(at)}" : "Never synced";
        if (status.RebootPending) yield return "reboot pending";
        if (!status.PolicyFetchOk) yield return "policy from cache";
        yield return $"agent {status.AgentVersion}";
    }

    private static string Ago(DateTimeOffset at)
    {
        var span = DateTimeOffset.Now - at;
        return span.TotalSeconds < 90 ? "just now"
            : span.TotalMinutes < 90 ? $"{(int)span.TotalMinutes} min ago"
            : span.TotalHours < 36 ? $"{(int)span.TotalHours} h ago"
            : $"{(int)span.TotalDays} d ago";
    }

    private void Place()
    {
        var area = SystemParameters.WorkArea;
        var screen = SystemParameters.PrimaryScreenHeight;
        var height = ActualHeight > 0 ? ActualHeight : 320;
        Left = area.Right - Width - Gap;
        Top = area.Top > 0 && area.Bottom >= screen ? area.Top + Gap : area.Bottom - height - Gap;
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        var source = (HwndSource)PresentationSource.FromVisual(this)!;
        source.CompositionTarget.BackgroundColor = Colors.Transparent;
        Dress();
    }

    protected override void OnContentRendered(EventArgs e)
    {
        base.OnContentRendered(e);
        Dress();
    }

    private void Dress()
    {
        if (Dwm.Dress(new WindowInteropHelper(this).Handle)) Backdrop.Background = System.Windows.Media.Brushes.Transparent;
        else if (SystemParameters.HighContrast) Backdrop.Background = System.Windows.SystemColors.WindowBrush;
        else Backdrop.SetResourceReference(System.Windows.Controls.Border.BackgroundProperty, "SolidBackgroundFillColorBaseBrush");
    }

    private async void OnSync(object sender, RoutedEventArgs e)
    {
        SyncButton.IsEnabled = false;
        SyncButton.Content = "Requesting…";
        SyncButton.Content = await send(new PipeRequest(PipeCommand.Sync)) ? "Sync requested" : "Request failed";
        await Task.Delay(TimeSpan.FromSeconds(3));
        SyncButton.Content = "Sync now";
        SyncButton.IsEnabled = true;
    }

    private async void OnPause(object sender, RoutedEventArgs e) => await send(latest?.Paused == true
        ? new PipeRequest(PipeCommand.Resume)
        : new PipeRequest(PipeCommand.Pause, 60));

    private void OnGrafana(object sender, RoutedEventArgs e)
        => Open($"{GrafanaBase}?var-instance={latest?.Host ?? Environment.MachineName.ToLowerInvariant()}");

    private void OnEventViewer(object sender, RoutedEventArgs e) => Open("eventvwr.msc");

    private void OnStatusFile(object sender, RoutedEventArgs e) => Open(Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Lookout", "status.json"));

    public static void Open(string target)
    {
        try
        {
            Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
        }
        catch (Exception)
        {
        }
    }

    private sealed record ComponentRow(string Name, Brush Dot, string Detail, string State);
}

public static class StatusColors
{
    public static readonly Color Healthy = Color.FromRgb(0x2E, 0xA0, 0x43);
    public static readonly Color Attention = Color.FromRgb(0xE3, 0xA0, 0x08);
    public static readonly Color Down = Color.FromRgb(0xD1, 0x24, 0x2F);
    public static readonly Color Unknown = Color.FromRgb(0x8A, 0x8A, 0x8A);

    public static Color For(Overall? overall) => overall switch
    {
        Overall.Healthy => Healthy,
        Overall.Attention => Attention,
        Overall.Down => Down,
        _ => Unknown,
    };

    public static Brush Brush(Overall? overall)
    {
        var brush = new SolidColorBrush(For(overall));
        brush.Freeze();
        return brush;
    }
}

public static class Dwm
{
    private const int UseImmersiveDarkMode = 20;
    private const int WindowCornerPreference = 33;
    private const int SystemBackdropType = 38;
    private const int CornerRound = 2;
    private const int BackdropTransient = 3;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint hwnd, int attribute, ref int value, int size);

    public static bool Dress(nint hwnd)
    {
        var dark = Theme.AppsAreDark ? 1 : 0;
        var round = CornerRound;
        var acrylic = !SystemParameters.HighContrast && Theme.Transparency;
        var backdrop = acrylic ? BackdropTransient : 1;
        _ = DwmSetWindowAttribute(hwnd, UseImmersiveDarkMode, ref dark, sizeof(int));
        _ = DwmSetWindowAttribute(hwnd, WindowCornerPreference, ref round, sizeof(int));
        return DwmSetWindowAttribute(hwnd, SystemBackdropType, ref backdrop, sizeof(int)) == 0 && acrylic;
    }
}

public static class Theme
{
    private const string Personalize = @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

    public static bool Transparency => Read("EnableTransparency") == 1;

    public static bool AppsAreDark => Read("AppsUseLightTheme") == 0;

    public static bool TaskbarIsDark => Read("SystemUsesLightTheme") == 0;

    private static int Read(string value)
    {
        try
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(Personalize);
            return key?.GetValue(value) as int? ?? 0;
        }
        catch (Exception)
        {
            return 0;
        }
    }
}
