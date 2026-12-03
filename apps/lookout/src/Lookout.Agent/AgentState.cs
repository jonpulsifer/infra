namespace Lookout.Agent;

public sealed class AgentState
{
    private readonly Lock gate = new();
    private readonly SemaphoreSlim wake = new(0);
    private StatusReport? latest;
    private DateTimeOffset? pausedUntil;
    private bool forceNext;

    public StatusReport? Latest
    {
        get { lock (gate) return latest; }
        set { lock (gate) latest = value; }
    }

    public DateTimeOffset? PausedUntil
    {
        get { lock (gate) return pausedUntil; }
        set { lock (gate) pausedUntil = value; }
    }

    public bool IsPaused(DateTimeOffset now) => PausedUntil is { } until && until > now;

    public void RequestSync(bool force)
    {
        lock (gate) forceNext |= force;
        wake.Release();
    }

    public async Task<bool> WaitAsync(TimeSpan interval, CancellationToken ct)
    {
        await wake.WaitAsync(interval, ct);
        while (wake.CurrentCount > 0) wake.Wait(0, ct);
        lock (gate)
        {
            var force = forceNext;
            forceNext = false;
            return force;
        }
    }
}
