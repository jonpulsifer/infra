namespace Lookout;

public static class Pipe
{
    public const string Name = "lookout";
}

public enum PipeCommand
{
    Status,
    Sync,
    Pause,
    Resume,
}

public sealed record PipeRequest(PipeCommand Command, int? Minutes = null);

public sealed record PipeResponse(bool Ok, string? Error, StatusReport? Status);
