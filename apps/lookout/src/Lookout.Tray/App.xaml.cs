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

    protected override void OnExit(ExitEventArgs e)
    {
        tray?.Dispose();
        instance?.Dispose();
        base.OnExit(e);
    }
}
