<#
.SYNOPSIS
    Run daily rotating Baidu SEO URL push for https://agentied.work (local Windows helper).
.DESCRIPTION
    Calls tools/push_baidu_seo.py with --rotate-daily and a local JSON state file.
    Reads BAIDU_PUSH_TOKEN from the current process environment or the Windows User
    environment variable without printing secrets.
.EXAMPLE
    .\tools\run-baidu-daily-push.ps1 -DryRun
.EXAMPLE
    .\tools\run-baidu-daily-push.ps1 -Limit 10
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [ValidateRange(1, 10000)]
    [int]$Limit = 10,
    [string]$StateFile = "",
    [string]$Site = "https://agentied.work",
    [string]$Date = "",
    [Nullable[int]]$Offset = $null
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($StateFile)) {
    $localAppData = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($localAppData)) {
        $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    }
    $StateFile = Join-Path (Join-Path $localAppData "agentied-seo") "baidu-push-state.json"
}

$scriptPath = Join-Path $PSScriptRoot "push_baidu_seo.py"
if (-not (Test-Path -LiteralPath $scriptPath)) {
    [Console]::Error.WriteLine("Required script not found: $scriptPath")
    exit 2
}

$token = $env:BAIDU_PUSH_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) {
    $token = [Environment]::GetEnvironmentVariable("BAIDU_PUSH_TOKEN", "User")
}

if (-not $DryRun -and [string]::IsNullOrWhiteSpace($token)) {
    [Console]::Error.WriteLine("BAIDU_PUSH_TOKEN is not set in process or User environment variables. Configure BAIDU_PUSH_TOKEN before live push, or pass -DryRun to preview.")
    exit 2
}

$pythonExe = $null
$pythonPrefixArgs = @()

$pyCmd = Get-Command "py" -ErrorAction SilentlyContinue
if ($null -ne $pyCmd) {
    $pythonExe = $pyCmd.Source
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        & $pythonExe -3.12 --version *> $null
        $py312Exit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($py312Exit -eq 0) {
        $pythonPrefixArgs = @("-3.12", "-B")
    } else {
        $pythonPrefixArgs = @("-3", "-B")
    }
} else {
    $pythonCmd = Get-Command "python" -ErrorAction SilentlyContinue
    if ($null -eq $pythonCmd) {
        [Console]::Error.WriteLine("Python interpreter ('py' or 'python') was not found in PATH.")
        exit 2
    }
    $pythonExe = $pythonCmd.Source
    $pythonPrefixArgs = @("-B")
}

$cliArgs = @()
$cliArgs += $pythonPrefixArgs
$cliArgs += @(
    $scriptPath,
    "--site", $Site,
    "--rotate-daily",
    "--limit", "$Limit",
    "--state-file", $StateFile
)
if (-not [string]::IsNullOrWhiteSpace($Date)) {
    $cliArgs += @("--date", $Date)
}
if ($null -ne $Offset) {
    $cliArgs += @("--offset", "$Offset")
}
if ($DryRun) {
    $cliArgs += "--dry-run"
}

$prevToken = $env:BAIDU_PUSH_TOKEN
$hadPrevToken = Test-Path Env:BAIDU_PUSH_TOKEN
try {
    if (-not [string]::IsNullOrWhiteSpace($token)) {
        $env:BAIDU_PUSH_TOKEN = $token
    }
    & $pythonExe @cliArgs
    $exitCode = $LASTEXITCODE
} finally {
    if ($hadPrevToken) {
        $env:BAIDU_PUSH_TOKEN = $prevToken
    } elseif (Test-Path Env:BAIDU_PUSH_TOKEN) {
        Remove-Item Env:BAIDU_PUSH_TOKEN -ErrorAction SilentlyContinue
    }
}

exit $exitCode
