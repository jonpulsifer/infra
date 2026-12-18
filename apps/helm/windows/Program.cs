using Microsoft.Win32;

namespace Deckhand;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        using var instance = new Mutex(true, Controller.InstanceName, out var first);
        if (!first) return;
        ApplicationConfiguration.Initialize();
        using var tray = new Tray();
        Application.Run(tray);
    }
}

internal sealed class Tray : ApplicationContext
{
    const string Startup = @"Software\Microsoft\Windows\CurrentVersion\Run";
    readonly NotifyIcon icon = new() { Icon = SystemIcons.Application, Text = "Deckhand", Visible = true };
    readonly ToolStripMenuItem state = new("Choose a port") { Enabled = false };
    readonly ContextMenuStrip menu = new();
    readonly Controller controller;

    public Tray()
    {
        controller = new Controller(Alert);
        controller.Changed += () => icon.Text = state.Text = controller.Summary;
        icon.ContextMenuStrip = menu;
        icon.DoubleClick += (_, _) => controller.OpenEditor();
        menu.Items.Add(state);
        var ports = new ToolStripMenuItem("Keybow port");
        menu.Items.Add(ports);
        menu.Items.Add("Open configurator", null, (_, _) => controller.OpenEditor());
        menu.Items.Add("Import profile…", null, (_, _) => controller.Import());
        menu.Items.Add("Open local folder", null, (_, _) => controller.OpenFolder());
        menu.Items.Add("Follow game", null, (_, _) => controller.Change(null));
        foreach (var name in Profile.Names) menu.Items.Add(name, null, (_, _) => controller.Change(name));
        var pause = new ToolStripMenuItem("Pause USB", null, (_, _) => controller.TogglePause());
        var startup = new ToolStripMenuItem("Start at sign-in", null, (_, _) => ToggleStartup());
        menu.Items.Add(pause);
        menu.Items.Add(startup);
        menu.Items.Add("Exit", null, (_, _) => ExitThread());
        menu.Opening += (_, _) =>
        {
            pause.Checked = controller.Paused;
            using var run = Registry.CurrentUser.OpenSubKey(Startup);
            startup.Checked = run?.GetValue("Deckhand") is string;
            ports.DropDownItems.Clear();
            ports.DropDownItems.Add("Disconnect", null, (_, _) => controller.SelectPort(""));
            foreach (var name in Controller.Ports())
                ports.DropDownItems.Add(new ToolStripMenuItem(name, null, (_, _) => controller.SelectPort(name)) { Checked = name == controller.Selected });
        };
        if (controller.Selected == "") Alert("Right-click the tray icon to import a profile and select the Keybow port.");
    }

    void Alert(string text) => icon.ShowBalloonTip(3500, "Deckhand", text, ToolTipIcon.Info);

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

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            controller.Dispose();
            icon.Visible = false;
            icon.Dispose();
            menu.Dispose();
        }
        base.Dispose(disposing);
    }
}
