using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Deckhand;

internal record Binding(string Action, string Color, bool Pulse, string Double = "", string Hold = "")
{
    public string Light(Func<string, string?> status) =>
        status(Action) ?? (Action == "" && Hold == "" && Double == "" ? "#000000" : Color);
}

internal record Profile(int Version, int Brightness, string[] Games, Dictionary<string, Binding[]> Decks)
{
    public static readonly string[] Names = ["Desktop", "Gaming", "Operations"];
    static readonly HashSet<string> Allowed = [
        "", "switch", "auto", "edit", "sound", "quieter", "louder", "mute", "play", "previous", "next",
        "steam", "cs2", "captures", "tailscale", "lookout", "api1", "api2", "api3", "api4",
        "/mate", "/mate/sessions", "/settings/mate/agents", "/mate/automations", "/terminal", "/overview",
        "/apps", "/builds", "/deploys", "/targets", "/datastores", "/functions", "/settings/connections"
    ];

    static bool Valid(string? id) => id != null && (Allowed.Contains(id) ||
        (id.StartsWith("thread:", StringComparison.Ordinal) && id.Length is > 7 and <= 167 && !id.Any(char.IsControl)));

    public static Profile Parse(string text)
    {
        var p = JsonSerializer.Deserialize<Profile>(text, JsonSerializerOptions.Web);
        if (p is not { Version: 1, Brightness: >= 1 and <= 40, Games.Length: <= 32, Decks.Count: 3 } ||
            p.Games.Any(g => g == null || !Regex.IsMatch(g, @"\A[-a-z0-9_. ]{1,64}\z")) ||
            Names.Any(name => !p.Decks.TryGetValue(name, out var keys) || keys is not { Length: 16 } ||
                keys.Any(k => k == null || !Valid(k.Action) || !Valid(k.Double) || !Valid(k.Hold) ||
                    k.Color == null || !Regex.IsMatch(k.Color, @"\A#[a-fA-F0-9]{6}\z"))))
            throw new InvalidDataException("Invalid Deckhand profile");
        return p;
    }

    public string Automatic(string process) => Games.Contains(process, StringComparer.OrdinalIgnoreCase) ? "Gaming" : "Desktop";

    public string Frame(string deck, Func<string, string?> status)
    {
        var line = new StringBuilder("L");
        foreach (var key in Decks[deck])
        {
            var color = key.Light(status);
            line.Append(key.Pulse ? 'P' : 'S');
            foreach (var channel in new[] { 1, 3, 5 })
                line.Append(((Convert.ToInt32(color.Substring(channel, 2), 16) * Brightness + 50) / 100).ToString("x2"));
        }
        return line.Append('\n').ToString();
    }
}

internal sealed class Gesture
{
    long? down, pending;
    bool consumed;
    public string? Event(Binding key, bool pressed, long now)
    {
        if (pressed)
        {
            if (down != null) return null;
            down = now;
            if (pending != null && now - pending <= 280)
            {
                pending = null;
                consumed = true;
                return key.Double;
            }
            return key.Hold == "" && key.Double == "" ? key.Action : null;
        }
        if (down == null) return null;
        var elapsed = now - down.Value;
        down = null;
        if (consumed) { consumed = false; return null; }
        if (key.Hold != "" && elapsed >= 600) return key.Hold;
        if (key.Double != "") { pending = now; return null; }
        return key.Hold == "" ? null : key.Action;
    }

    public string? Tick(Binding key, long now)
    {
        if (pending is long start && now - start > 280) { pending = null; return key.Action; }
        return null;
    }
}

internal static class Slot
{
    public static Uri Destination(string id, string config)
    {
        if (id is not ("api1" or "api2" or "api3" or "api4")) throw new InvalidDataException();
        var urls = JsonSerializer.Deserialize<Dictionary<string, string>>(config);
        if (urls == null || !urls.TryGetValue(id, out var value) || !Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            uri.Scheme != Uri.UriSchemeHttps || uri.UserInfo != "" || uri.Fragment != "") throw new InvalidDataException();
        return uri;
    }
}
