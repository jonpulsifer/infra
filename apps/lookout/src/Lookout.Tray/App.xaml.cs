using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Lookout.Tray;

public partial class App : System.Windows.Application
{
    private Mutex? instance;
    private TrayIcon? tray;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        if (e.Args is ["--test-flyouts"])
        {
            TestFlyouts();
            Shutdown();
            return;
        }
        instance = new Mutex(false, @"Local\Lookout.Tray", out var first);
        if (!first)
        {
            Shutdown();
            return;
        }
        _ = SetCurrentProcessExplicitAppUserModelID(Toasts.AppUserModelId);
        tray = new TrayIcon(new PipeClient());
        tray.Start();
    }

    private void TestFlyouts()
    {
        var now = DateTimeOffset.Now;
        var report = new StatusReport(TrayIcon.TrayVersion.ToString(), "test", now, now, true, true, null, null, false,
            [new ComponentState("ohmgraphite", "1.2.3", "1.2.3+build", true, true, true, [])], [], []);
        foreach (var mode in new[] { ThemeMode.System, ThemeMode.Light, ThemeMode.Dark })
        {
            ThemeMode = mode;
            foreach (var actions in new[] { true, false })
            {
                using var host = new DeckhandHost(_ => { }, () => { });
                var flyout = new Flyout(_ => Task.FromResult(false), host, () => Task.CompletedTask);
                flyout.Update(null, false, ProcessSnapshot.From([]));
                flyout.Toggle(actions);
                CheckLayout(flyout, actions ? flyout.QuickDeck : flyout.DeckShortcut);
                if (!actions)
                {
                    flyout.Update(report, true);
                    CheckLayout(flyout, flyout.SyncButton);
                    var rows = flyout.Components;
                    var row = (ContentPresenter)rows.ItemContainerGenerator.ContainerFromIndex(0);
                    var name = (TextBlock)rows.ItemTemplate.FindName("ComponentName", row);
                    var version = (TextBlock)rows.ItemTemplate.FindName("ComponentVersion", row);
                    if (name.Text != "OhmGraphite" || version.Text != "1.2.3" || Ink(name) != Ink(flyout.Headline))
                        throw new InvalidOperationException("Incorrect component label, version or foreground");
                    flyout.Tabs.SelectedItem = flyout.Keys;
                    CheckLayout(flyout, flyout.EnableButton);
                }
                flyout.Hide();
                flyout.Close();
            }
        }
    }

    private static void CheckLayout(Flyout flyout, FrameworkElement element)
    {
        flyout.Dispatcher.Invoke(flyout.UpdateLayout, System.Windows.Threading.DispatcherPriority.ApplicationIdle);
        if (element.ActualHeight <= 0 || element.Language.GetSpecificCulture().IsNeutralCulture)
            throw new InvalidOperationException($"Could not render {element.Name}");
        var primary = (SolidColorBrush)flyout.FindResource("TextFillColorPrimaryBrush");
        var label = flyout.Actions.IsSelected ? flyout.TrayBuild : flyout.Keys.IsSelected ? flyout.DeckTitle : flyout.Headline;
        var surface = (SolidColorBrush)flyout.FindResource("SolidBackgroundFillColorBaseBrush");
        if (Ink(label) != primary.Color || Ink(flyout.Headline) != primary.Color ||
            !SystemParameters.HighContrast && Math.Abs(primary.Color.R - surface.Color.R) < 128)
            throw new InvalidOperationException($"Missing theme foreground or contrast on {label.Name}");
    }

    private static System.Windows.Media.Color Ink(TextBlock label) => ((SolidColorBrush)label.Foreground).Color;

    protected override void OnExit(ExitEventArgs e)
    {
        tray?.Dispose();
        instance?.Dispose();
        base.OnExit(e);
    }
}
