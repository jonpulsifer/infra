using System.Runtime.InteropServices;
using System.Windows;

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

    private static void TestFlyouts()
    {
        using var host = new DeckhandHost(_ => { }, () => { });
        foreach (var actions in new[] { true, false })
        {
            var flyout = new Flyout(_ => Task.FromResult(false), host, () => Task.CompletedTask);
            flyout.Update(null, false, ProcessSnapshot.From([]));
            flyout.Toggle(actions);
            flyout.Dispatcher.Invoke(flyout.UpdateLayout, System.Windows.Threading.DispatcherPriority.ApplicationIdle);
            var button = actions ? flyout.QuickDeck : flyout.DeckShortcut;
            if (button.ActualHeight <= 0 || button.Language.GetSpecificCulture().IsNeutralCulture)
                throw new InvalidOperationException($"Could not render {button.Name}");
            flyout.Hide();
            flyout.Close();
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        tray?.Dispose();
        instance?.Dispose();
        base.OnExit(e);
    }
}
