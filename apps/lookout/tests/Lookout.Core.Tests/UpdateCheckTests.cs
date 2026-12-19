using System.Text.Json;

namespace Lookout.Tests;

public class UpdateCheckTests
{
    private static readonly Version Running = new(0, 9, 0);

    [Fact]
    public async Task ChecksTheApprovedPolicyAndNotifiesOncePerNewerRelease()
    {
        var policy = Policy.Parse(Fixtures.PolicyJson) with
        {
            Agent = new AgentPolicy("0.10.0", "https://example.test/Lookout.msi", new string('A', 64)),
        };
        var result = await CheckAsync(JsonSerializer.Serialize(policy, Json.Options));
        Assert.False(result.Failed);
        Assert.Equal(new Version(0, 10, 0), result.Approved);
        Assert.True(result.ShouldNotify(null));
        Assert.True(result.ShouldNotify("0.9.0"));
        Assert.False(result.ShouldNotify("0.10.0"));
        Assert.False(result.ShouldNotify("0.11.0"));
    }

    [Theory]
    [InlineData("0.9.0")]
    [InlineData("0.2.0")]
    public void CurrentAndPreviewTraysDoNotPrompt(string approved)
    {
        var result = new UpdateCheck(Running, Version.Parse(approved));
        Assert.False(result.Available);
        Assert.False(result.ShouldNotify(null));
    }

    [Fact]
    public async Task NoAgentEntryIsNotAnError()
    {
        var result = await CheckAsync(Fixtures.PolicyJsonWithoutAgent);
        Assert.False(result.Failed);
        Assert.False(result.Available);
        Assert.Null(result.Approved);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("<html>")]
    [InlineData("{\"schema\":1,\"intervalMinutes\":30}")]
    public async Task OfflineOrMalformedResponsesAreNotReportedAsCurrent(string? json)
    {
        var result = await CheckAsync(json);
        Assert.True(result.Failed);
        Assert.False(result.ShouldNotify(null));
    }

    private static async Task<UpdateCheck> CheckAsync(string? json)
    {
        using var http = new HttpClient(new PolicyEndpoint(json));
        return await UpdateCheck.FetchAsync(http, Running, CancellationToken.None);
    }

    private sealed class PolicyEndpoint(string? json) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Equal(Policy.DefaultUrl, request.RequestUri?.AbsoluteUri);
            if (json is null) throw new HttpRequestException("offline");
            return Task.FromResult(new HttpResponseMessage { Content = new StringContent(json) });
        }
    }
}
