namespace Lookout;

public sealed class AgentUpdater(ISystem system, string runningVersion)
{
    public async Task<string?> UpdateAsync(Policy policy, CancellationToken ct)
    {
        if (policy.Agent is not { } agent || !Version.TryParse(runningVersion, out var running) ||
            !Version.TryParse(agent.Version, out var target) || target <= running) return null;

        var downloaded = await system.DownloadFileAsync(new Uri(agent.Url), agent.Sha256, ".msi", ct);
        var msi = Paths.UpdateMsi(system);
        system.CreateDirectory(Paths.StateDir(system));
        system.DeleteFile(msi);
        system.MoveFile(downloaded, msi);
        system.StartDetached("msiexec.exe", $"/i \"{msi}\" /qn /norestart");
        return $"upgrading {runningVersion} to {agent.Version}";
    }
}
