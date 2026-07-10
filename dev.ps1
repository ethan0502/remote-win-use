#requires -Version 5.1
<#
    dev.ps1 - Run the remote-win worker and/or controller for local development.

    Usage:
        .\dev.ps1                       # both (default): start worker on loopback,
                                            then run a controller health check against it
        .\dev.ps1 worker                 # worker only (alias: w) - long-running,
                                            binds $env:REMOTE_WIN_HOST:$env:REMOTE_WIN_PORT,
                                            runs in its own window with timestamped logging
        .\dev.ps1 controller <args...>   # controller only (alias: c) - one-shot
                                            passthrough to `npm run controller --`
                                            e.g. .\dev.ps1 controller screenshot -o shot.jpg
        .\dev.ps1 mcp                    # start the MCP stdio server manually
                                            (for use with an MCP inspector)

    Env vars (see skills/remote-win-use/SKILL.md for the full reference):
        $env:REMOTE_WIN_TOKEN   shared bearer secret, >=16 chars (openssl rand -hex 32) - required
        $env:REMOTE_WIN_HOST    worker bind address (default 127.0.0.1; set to your VPN IP for real remote use)
        $env:REMOTE_WIN_PORT    worker port (default 8765)
        $env:REMOTE_WIN_URL     controller/mcp target URL (default http://<host>:<port>)

    This is the machine remote-win-worker actually runs on in production (the
    controlled Windows PC) - "worker" is the mode you want for real use.
    "controller"/"mcp" are here mainly for testing the pipeline without a
    second machine, or for debugging a worker running elsewhere.

    Ctrl+C stops whatever was started and frees the worker port. Worker output
    is timestamped and teed into logs\worker.log (reset each run).
#>
param(
    [Parameter(Position = 0)]
    [string]$Target = 'both',

    [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
    [string[]]$Rest = @()
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$remoteWinDir = Join-Path $root 'remote-win'

if (-not $env:REMOTE_WIN_HOST) { $env:REMOTE_WIN_HOST = '127.0.0.1' }
if (-not $env:REMOTE_WIN_PORT) { $env:REMOTE_WIN_PORT = '8765' }

function Test-Token {
    if (-not $env:REMOTE_WIN_TOKEN) {
        Write-Host "[dev] REMOTE_WIN_TOKEN is not set (need >=16 chars, e.g. openssl rand -hex 32)." -ForegroundColor Red
        exit 1
    }
}

function ConvertTo-EncodedCmd {
    param([Parameter(Mandatory)][string]$Command)
    # powershell.exe -EncodedCommand expects Base64 of the UTF-16 LE bytes.
    [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($Command))
}

$script:worker = $null
$logsDir   = Join-Path $root 'logs'
$workerLog = Join-Path $logsDir 'worker.log'

function Stop-Worker {
    if ($script:worker -and -not $script:worker.HasExited) {
        # /T kills the entire child tree (npm -> tsx -> worker), /F = force
        & taskkill.exe /F /T /PID $script:worker.Id 2>&1 | Out-Null
    }
    $conns = Get-NetTCPConnection -LocalPort $env:REMOTE_WIN_PORT -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) { Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue }
    Write-Host "[dev] Stopped." -ForegroundColor Green
}

function Start-Worker {
    Test-Token
    if (-not (Test-Path $logsDir)) { New-Item -ItemType Directory -Path $logsDir | Out-Null }
    $sessionStart = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Set-Content -Path $workerLog -Value "===== remote-win WORKER session started $sessionStart =====" -Encoding Unicode

    Write-Host "[dev] Starting worker (remote-win on $($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)) in its own window..." -ForegroundColor Cyan
    Write-Host "[dev]   log -> $workerLog" -ForegroundColor DarkGray

    $workerInner = @"
`$Host.UI.RawUI.WindowTitle = 'remote-win worker'
`$env:REMOTE_WIN_TOKEN = '$($env:REMOTE_WIN_TOKEN)'
`$env:REMOTE_WIN_HOST  = '$($env:REMOTE_WIN_HOST)'
`$env:REMOTE_WIN_PORT  = '$($env:REMOTE_WIN_PORT)'
& npm.cmd run worker 2>&1 | ForEach-Object { "[`$(Get-Date -Format 'HH:mm:ss.fff')] `$_" } | Tee-Object -FilePath "$workerLog" -Append
"@
    $script:worker = Start-Process -FilePath 'powershell.exe' `
        -ArgumentList '-NoProfile', '-NoExit', '-EncodedCommand', (ConvertTo-EncodedCmd $workerInner) `
        -WorkingDirectory $remoteWinDir -PassThru
}

function Wait-Worker {
    Write-Host "[dev] Waiting for worker to answer /ping..." -ForegroundColor DarkGray
    $url = "http://$($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)/ping"
    for ($i = 0; $i -lt 20; $i++) {
        try {
            Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 1 | Out-Null
            Write-Host "[dev] Worker is up." -ForegroundColor Green
            return $true
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    Write-Host "[dev] Worker did not answer /ping in time." -ForegroundColor Red
    return $false
}

switch ($Target.ToLower()) {
    { $_ -in 'both', 'all' } {
        try {
            Start-Worker
            if (Wait-Worker) {
                Write-Host "[dev] Running controller health check against loopback worker..." -ForegroundColor Cyan
                $env:REMOTE_WIN_URL = "http://$($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)"
                Push-Location $remoteWinDir
                try { & npm.cmd run controller -- health } finally { Pop-Location }
            }
            Write-Host ""
            Write-Host "[dev]  Worker  http://$($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)" -ForegroundColor Green
            Write-Host "[dev]  Ctrl+C to stop." -ForegroundColor Yellow
            Wait-Process -Id $script:worker.Id
        } finally { Stop-Worker }
    }
    { $_ -in 'worker', 'w' } {
        try {
            Start-Worker
            Write-Host ""
            Write-Host "[dev]  Worker  http://$($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)" -ForegroundColor Green
            Write-Host "[dev]  Ctrl+C to stop." -ForegroundColor Yellow
            Wait-Process -Id $script:worker.Id
        } finally { Stop-Worker }
    }
    { $_ -in 'controller', 'c' } {
        Test-Token
        if (-not $env:REMOTE_WIN_URL) { $env:REMOTE_WIN_URL = "http://$($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)" }
        Push-Location $remoteWinDir
        try { & npm.cmd run controller -- @Rest } finally { Pop-Location }
    }
    'mcp' {
        Test-Token
        if (-not $env:REMOTE_WIN_URL) { $env:REMOTE_WIN_URL = "http://$($env:REMOTE_WIN_HOST):$($env:REMOTE_WIN_PORT)" }
        Write-Host "[dev] Starting MCP stdio server (attach an MCP client/inspector to this process)..." -ForegroundColor Cyan
        Push-Location $remoteWinDir
        try { & npm.cmd run mcp } finally { Pop-Location }
    }
    default {
        Write-Host "[dev] Unknown target: '$Target'" -ForegroundColor Red
        Write-Host "[dev] Use one of: both | worker (w) | controller (c) <args> | mcp"
        exit 1
    }
}
