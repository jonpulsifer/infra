namespace Lookout;

public sealed record ProcessSnapshot(IReadOnlyList<string> Running, IReadOnlyList<string> Missing)
{
    private static readonly string[] Agents = [Paths.ExporterService, Paths.OhmService, Paths.VectorProcess];

    public static ProcessSnapshot From(IEnumerable<string> processNames)
    {
        var names = processNames.ToHashSet(StringComparer.OrdinalIgnoreCase);
        return new(Agents.Where(names.Contains).ToArray(), Agents.Where(n => !names.Contains(n)).ToArray());
    }

    public string Summary => $"{Running.Count} of {Agents.Length} processes running";
}
