#Requires -Version 7.4
param([switch]$Setup)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Send-KthxMessage([string]$Message, [securestring]$Token) {
    $request = @{
        Uri = 'https://mcp.kthx.dev/mcp'
        Method = 'Post'
        Authentication = 'Bearer'
        Token = $Token
        Headers = @{ Accept = 'application/json, text/event-stream' }
        ContentType = 'application/json'
        Body = [Text.Encoding]::UTF8.GetBytes($Message)
        SslProtocol = 'Tls13'
        HttpVersion = '2.0'
        MaximumRedirection = 0
        MaximumRetryCount = 0
        ConnectionTimeoutSeconds = 15
        SkipHttpErrorCheck = $true
    }
    try {
        $response = Invoke-WebRequest @request
    } catch {
        throw 'kthx MCP connection failed. Check internet access and TLS 1.3 support.'
    }
    if ($response.StatusCode -eq 202) { return }
    if ($response.StatusCode -ne 200) { throw "kthx MCP returned HTTP $($response.StatusCode)." }
    if ([string]$response.Headers['Content-Type'] -notmatch '^application/json(;|$)') {
        throw 'Expected a JSON response from kthx MCP.'
    }
    try {
        $document = [Text.Json.JsonDocument]::Parse([string]$response.Content)
        return $document.RootElement.GetRawText().Replace("`r", '').Replace("`n", '')
    } catch {
        throw 'Invalid JSON response from kthx MCP.'
    } finally {
        ${document}?.Dispose()
    }
}

if (-not $IsWindows) { throw 'Token storage requires Windows DPAPI.' }
$path = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'kthx-mcp.dpapi'
if ($Setup) {
    $token = Read-Host 'Paste the kthx agent token without the Bearer prefix' -AsSecureString
    $json = Send-KthxMessage '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' $token
    $tools = ($json | ConvertFrom-Json -AsHashtable).result.tools
    if (-not $tools.Count) { throw 'No tools available. Token not saved.' }
    ConvertFrom-SecureString $token | Set-Content -LiteralPath $path
    Write-Host "Verified $($tools.Count) tools. Saved the encrypted token for this Windows account."
    Write-Host 'Use this server entry in your client configuration:'
    @"
[mcp_servers.kthx_external]
command = $(Join-Path $PSHOME 'pwsh.exe' | ConvertTo-Json)
args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', $($PSCommandPath | ConvertTo-Json)]
"@
    return
}

try {
    $token = Get-Content -LiteralPath $path | ConvertTo-SecureString
} catch {
    throw 'Run kthx-mcp.ps1 -Setup as this Windows user first.'
}
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
while ($null -ne ($line = [Console]::ReadLine())) {
    $reply = Send-KthxMessage $line $token
    if ($null -ne $reply) { [Console]::WriteLine($reply) }
}
