using System.Text.Json;

namespace Lookout;

public sealed record UpdateCheck(Version Running, Version? Approved, bool Failed = false)
{
    public bool Available => Approved > Running;

    public bool ShouldNotify(string? lastNotified) => Available &&
        (!Version.TryParse(lastNotified, out var previous) || Approved > previous);

    public static async Task<UpdateCheck> FetchAsync(HttpClient http, Version running, CancellationToken ct)
    {
        try
        {
            var json = await http.GetStringAsync(Policy.DefaultUrl, ct);
            var agent = Policy.Parse(json).Agent;
            return new(running, agent is null ? null : Version.Parse(agent.Version));
        }
        catch (Exception e) when (e is HttpRequestException or JsonException or PolicyException or InvalidOperationException ||
                                  e is OperationCanceledException && !ct.IsCancellationRequested)
        {
            return new(running, null, Failed: true);
        }
    }
}
