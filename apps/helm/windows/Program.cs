using System.Diagnostics;
using System.IO.Ports;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Deckhand;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        using var instance = new Mutex(true, @"Local\Deckhand.Tray", out var first);
        if (!first) return;
        ApplicationConfiguration.Initialize();
        using var tray = new Tray();
        Application.Run(tray);
    }
}

internal sealed class Tray : ApplicationContext
{
    const string Editor = "https://deckhand.lolwtf.dev/";
    const string ConsoleUrl = "https://kthx.lolwtf.ca/#";
    const string Startup = @"Software\Microsoft\Windows\CurrentVersion\Run";
    static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Deckhand");
    static readonly string Cache = Path.Combine(Home, "profile.json");
    static readonly string PortFile = Path.Combine(Home, "port.txt");
    static readonly string Lookout = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Lookout", "status.json");
    static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        { Timeout = TimeSpan.FromSeconds(6) };
    readonly NotifyIcon icon = new() { Icon = SystemIcons.Application, Text = "Deckhand", Visible = true };
    readonly System.Windows.Forms.Timer timer = new() { Interval = 30 };
    readonly ToolStripMenuItem state = new("Choose a port") { Enabled = false };
    readonly Dictionary<string, (string Color, long Until)> feedback = new();
    readonly HashSet<string> busy = [];
    readonly ContextMenuStrip menu = new();
    Profile profile;
    Gesture[] gestures = [];
    string deck = "Desktop", selected = "", line = "";
    string lookout = "#777777", tailscale = "#777777";
    bool pinned, active, paused, locked;
    SerialPort? port;
    long nextConnect, heartbeat, nextHealth, nextForeground;

    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint window, out uint pid);
    [DllImport("user32.dll")] static extern nint GetShellWindow();
    [DllImport("user32.dll", ExactSpelling = true)] static extern bool PostMessageW(nint window, uint message, nint sender, nint data);

    public Tray()
    {
        Directory.CreateDirectory(Home);
        using var embedded = new StreamReader(typeof(Tray).Assembly.GetManifestResourceStream("Deckhand.default.json")!);
        profile = Profile.Parse(embedded.ReadToEnd());
        ResetGestures();
        try
        {
            if (File.Exists(Cache)) profile = Profile.Parse(ReadSmall(Cache));
            if (File.Exists(PortFile)) selected = ReadSmall(PortFile);
        }
        catch (Exception) { Alert("Check the saved profile and select the port again."); }
        icon.ContextMenuStrip = menu;
        icon.DoubleClick += (_, _) => Open(Editor);
        menu.Items.Add(state);
        var ports = new ToolStripMenuItem("Keybow port");
        menu.Items.Add(ports);
        menu.Items.Add("Open configurator", null, (_, _) => Open(Editor));
        menu.Items.Add("Import profile…", null, (_, _) => Import());
        menu.Items.Add("Open local folder", null, (_, _) => Open(Home));
        menu.Items.Add("Follow game", null, (_, _) => Change(null));
        foreach (var name in Profile.Names) menu.Items.Add(name, null, (_, _) => Change(name));
        var pause = new ToolStripMenuItem("Pause USB", null, (_, _) => { paused = !paused; Disconnect(); });
        var startup = new ToolStripMenuItem("Start at sign-in", null, (_, _) => ToggleStartup());
        menu.Items.Add(pause);
        menu.Items.Add(startup);
        menu.Items.Add("Exit", null, (_, _) => ExitThread());
        menu.Opening += (_, _) =>
        {
            pause.Checked = paused;
            using var run = Registry.CurrentUser.OpenSubKey(Startup);
            startup.Checked = run?.GetValue("Deckhand") is string;
            ports.DropDownItems.Clear();
            ports.DropDownItems.Add("Disconnect", null, (_, _) => SelectPort(""));
            foreach (var name in SerialPort.GetPortNames().Where(ValidPort).Order())
                ports.DropDownItems.Add(new ToolStripMenuItem(name, null, (_, _) => SelectPort(name)) { Checked = name == selected });
        };
        SystemEvents.SessionSwitch += SessionChanged;
        timer.Tick += (_, _) => Tick();
        timer.Start();
        if (selected == "") Alert("Right-click the tray icon to import a profile and select the Keybow port.");
    }

    static string ReadSmall(string path)
    {
        if (new FileInfo(path).Length > 65536) throw new InvalidDataException();
        return File.ReadAllText(path);
    }

    static bool ValidPort(string name) => Regex.IsMatch(name, @"\ACOM[1-9][0-9]{0,3}\z");
    void Alert(string text) => icon.ShowBalloonTip(3500, "Deckhand", text, ToolTipIcon.Info);
    void Open(string destination)
    {
        try { Process.Start(new ProcessStartInfo(destination) { UseShellExecute = true })?.Dispose(); }
        catch (Exception) { Alert("Windows could not open this shortcut."); }
    }

    void Import()
    {
        using var dialog = new OpenFileDialog { Filter = "Deckhand profile|*.json" };
        if (dialog.ShowDialog() != DialogResult.OK) return;
        try
        {
            var next = Profile.Parse(ReadSmall(dialog.FileName));
            var slots = next.Decks.Values.SelectMany(keys => keys).SelectMany(k => new[] { k.Action, k.Double, k.Hold })
                .Where(id => id.StartsWith("api", StringComparison.Ordinal)).Distinct().Order().ToArray();
            if (slots.Length > 0 && MessageBox.Show($"Allow physical keys to trigger {string.Join(", ", slots)} from your local hooks.json?",
                "Deckhand", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            File.WriteAllText(Cache + ".tmp", JsonSerializer.Serialize(next, JsonSerializerOptions.Web));
            File.Move(Cache + ".tmp", Cache, true);
            profile = next;
            Change(null);
            Alert("Profile saved. Following the foreground game.");
        }
        catch (Exception) { Alert("Cannot import this profile. The previous profile stays active."); }
    }

    void ToggleStartup()
    {
        try
        {
            using var key = Registry.CurrentUser.CreateSubKey(Startup);
            if (key.GetValue("Deckhand") != null) key.DeleteValue("Deckhand");
            else key.SetValue("Deckhand", $"\"{Application.ExecutablePath}\"");
        }
        catch (Exception) { Alert("Could not change sign-in settings."); }
    }

    void SelectPort(string name)
    {
        Disconnect();
        selected = name;
        paused = false;
        try { File.WriteAllText(PortFile, name); }
        catch (Exception) { Alert("Could not save the port selection."); }
    }

    void SessionChanged(object sender, SessionSwitchEventArgs e)
    {
        if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect)
        {
            locked = true;
            Disconnect();
        }
        if (e.Reason == SessionSwitchReason.SessionUnlock) locked = false;
    }

    void ResetGestures() => gestures = Enumerable.Range(0, 16).Select(_ => new Gesture()).ToArray();
    void Change(string? name)
    {
        pinned = name != null;
        deck = name ?? profile.Automatic(Foreground());
        ResetGestures();
    }

    static string Foreground()
    {
        try
        {
            GetWindowThreadProcessId(GetForegroundWindow(), out var pid);
            using var process = Process.GetProcessById((int)pid);
            return process.ProcessName;
        }
        catch (Exception) { return ""; }
    }

    void Disconnect()
    {
        active = false;
        line = "";
        ResetGestures();
        try { port?.Dispose(); } catch (IOException) { }
        port = null;
        nextConnect = Environment.TickCount64 + 1500;
    }

    void Tick()
    {
        var now = Environment.TickCount64;
        var mode = paused || locked ? "Paused" : !ValidPort(selected) ? "Choose a port" : active ? selected : $"Waiting for {selected}";
        icon.Text = state.Text = $"Deckhand · {mode} · {deck}{(pinned ? "" : " (auto)")}";
        if (paused || locked || !ValidPort(selected)) return;
        try
        {
            if (port == null)
            {
                if (now < nextConnect) return;
                port = new SerialPort(selected, 115200) { DtrEnable = true, ReadTimeout = 80, WriteTimeout = 100 };
                port.Open();
                port.DiscardInBuffer();
                heartbeat = now;
            }
            if (now - heartbeat > 2000) { Disconnect(); return; }
            if (now >= nextForeground && !pinned)
            {
                var next = profile.Automatic(Foreground());
                if (next != deck) { deck = next; ResetGestures(); }
                nextForeground = now + 500;
            }
            if (now >= nextHealth)
            {
                RefreshHealth();
                nextHealth = now + 5000;
            }
            for (int i = 0; i < 16 && active; i++) Run(gestures[i].Tick(profile.Decks[deck][i], now));
            int available = port.BytesToRead;
            if (available > 256) { Disconnect(); return; }
            for (var n = 0; n < available; n++)
            {
                var ch = (char)port.ReadByte();
                if (ch != '\n') { if (line.Length < 6) line += ch; continue; }
                var input = line;
                line = "";
                if (input == "DECK1")
                {
                    heartbeat = now;
                    port.Write(profile.Frame(deck, Status));
                    active = true;
                }
                else if (active && Regex.IsMatch(input, @"\A[KU]([0-9]|1[0-5])\z"))
                {
                    int index = int.Parse(input[1..]);
                    Run(gestures[index].Event(profile.Decks[deck][index], input[0] == 'K', now));
                }
            }
        }
        catch (Exception) { Disconnect(); }
    }

    void RefreshHealth()
    {
        try
        {
            using var report = JsonDocument.Parse(ReadSmall(Lookout));
            var root = report.RootElement;
            lookout = DateTimeOffset.UtcNow - root.GetProperty("generatedAt").GetDateTimeOffset() > TimeSpan.FromDays(2)
                ? "#777777" : root.GetProperty("overall").GetString() switch
                { "Healthy" => "#bafa72", "Attention" => "#ffb950", "Down" => "#ff617a", _ => "#777777" };
        }
        catch (Exception) { lookout = "#777777"; }
        try
        {
            tailscale = NetworkInterface.GetAllNetworkInterfaces().Any(i => i.Name.Equals("Tailscale", StringComparison.OrdinalIgnoreCase)
                && i.OperationalStatus == OperationalStatus.Up) ? "#bafa72" : "#777777";
        }
        catch (Exception) { tailscale = "#777777"; }
    }

    string? Status(string id) => id switch
    {
        "lookout" => lookout,
        "tailscale" => tailscale,
        "auto" when !pinned => "#bafa72",
        _ when busy.Contains(id) => "#ffb950",
        _ when feedback.TryGetValue(id, out var result) && result.Until > Environment.TickCount64 => result.Color,
        _ => null
    };

    void Run(string? id)
    {
        if (string.IsNullOrEmpty(id)) return;
        if (id.StartsWith('/')) { Open(ConsoleUrl + id); return; }
        if (id.StartsWith("thread:", StringComparison.Ordinal)) { Open(ConsoleUrl + "/mate/" + Uri.EscapeDataString(id[7..])); return; }
        switch (id)
        {
            case "switch": Change(Profile.Names[(Array.IndexOf(Profile.Names, deck) + 1) % Profile.Names.Length]); break;
            case "auto": Change(null); break;
            case "edit": Open(Editor); break;
            case "lookout": Open(Lookout); break;
            case "tailscale": Open("https://login.tailscale.com/admin/machines"); break;
            case "sound": Open("ms-settings:sound"); break;
            case "captures": Open("ms-settings:gaming-gamedvr"); break;
            case "steam": Open("steam://open/games"); break;
            case "cs2": Open("steam://rungameid/730"); break;
            case "api1" or "api2" or "api3" or "api4": _ = Send(id); break;
            default:
                var code = id switch { "mute" => 8, "quieter" => 9, "louder" => 10, "next" => 11, "previous" => 12, "play" => 14, _ => 0 };
                var shell = GetShellWindow();
                if (code != 0 && shell != 0) PostMessageW(shell, 0x0319, shell, code << 16);
                break;
        }
    }

    async Task Send(string id)
    {
        if (!busy.Add(id)) return;
        var ok = false;
        try
        {
            var uri = Slot.Destination(id, ReadSmall(Path.Combine(Home, "hooks.json")));
            using var request = new HttpRequestMessage(HttpMethod.Post, uri) { Content = new StringContent("{}", System.Text.Encoding.UTF8, "application/json") };
            string? token = Environment.GetEnvironmentVariable($"DECKHAND_{id.ToUpperInvariant()}_TOKEN", EnvironmentVariableTarget.User);
            if (!string.IsNullOrEmpty(token)) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
            ok = response.IsSuccessStatusCode;
        }
        catch (Exception) { ok = false; }
        finally
        {
            busy.Remove(id);
            feedback[id] = (ok ? "#bafa72" : "#ff617a", Environment.TickCount64 + 1800);
            if (!ok && icon.Visible) Alert($"{id} failed. Check hooks.json and the API.");
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            SystemEvents.SessionSwitch -= SessionChanged;
            timer.Dispose();
            Disconnect();
            icon.Visible = false;
            icon.Dispose();
            menu.Dispose();
        }
        base.Dispose(disposing);
    }
}
