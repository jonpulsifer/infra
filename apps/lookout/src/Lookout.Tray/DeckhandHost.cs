using Deckhand;
using Microsoft.Win32;

namespace Lookout.Tray;

internal sealed class DeckhandHost(Action<string> alert, Action showLookout) : IDisposable
{
    private const string Settings = @"HKEY_CURRENT_USER\Software\Lookout";
    private Mutex? instance;
    public Controller? Device { get; private set; }
    public string? Error { get; private set; }
    public event Action? Changed;

    public void Restore()
    {
        try
        {
            if (Registry.GetValue(Settings, "Deckhand", 0) is 1) Enable();
        }
        catch (Exception) { Error = "Cannot read Deckhand settings."; }
    }

    public void Toggle()
    {
        if (Device is null) Enable();
        else Dispose();
        try
        {
            Registry.SetValue(Settings, "Deckhand", Device is null ? 0 : 1);
        }
        catch (Exception) { alert("Cannot save the Deckhand preference for next time."); }
        Changed?.Invoke();
    }

    private void Enable()
    {
        try
        {
            instance = new Mutex(false, Controller.InstanceName, out var first);
            if (!first)
            {
                Dispose();
                Error = "Exit the standalone Deckhand tray, then try again.";
                return;
            }
            Device = new Controller(alert, showLookout);
            Device.Changed += () => Changed?.Invoke();
            Error = null;
        }
        catch (Exception)
        {
            Dispose();
            Error = "Cannot start Deckhand. Check access to the local profile folder.";
        }
    }

    public void Dispose()
    {
        Device?.Dispose();
        Device = null;
        instance?.Dispose();
        instance = null;
    }
}
