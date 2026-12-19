using System.Reflection;
using System.Text.Json;

namespace Lookout.Agent;

public sealed record AgentSettings(Uri PolicyUrl)
{
    public static readonly string Version =
        Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.0.0";

    public static AgentSettings Load(ISystem system)
    {
        var json = system.ReadText(Paths.Settings(system));
        if (json is null) return new AgentSettings(new Uri(Policy.DefaultUrl));
        var file = JsonSerializer.Deserialize<SettingsFile>(json, Json.Options);
        var url = string.IsNullOrWhiteSpace(file?.PolicyUrl) ? Policy.DefaultUrl : file.PolicyUrl;
        return new AgentSettings(new Uri(url));
    }

    private sealed record SettingsFile(string? PolicyUrl);
}
