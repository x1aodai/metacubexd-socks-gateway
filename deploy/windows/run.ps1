param(
    [Parameter(Mandatory = $true)][string]$DataDir,
    [switch]$AllowLanManagement
)
$ErrorActionPreference = 'Stop'
$installDir = Split-Path -Parent $PSScriptRoot
$env:DATA_DIR = $DataDir
$env:MIHOMO_BIN = Join-Path $installDir 'bin\mihomo.exe'
$env:UI_DIST = Join-Path $installDir 'ui'
$env:ADMIN_PASSWORD_FILE = Join-Path $DataDir 'secrets\admin_password'
$env:GATEWAY_MASTER_KEY_FILE = Join-Path $DataDir 'secrets\gateway_master_key'
$env:CLASH_SECRET_FILE = Join-Path $DataDir 'secrets\clash_secret'
$env:SESSION_COOKIE_SECURE = 'false' # HTTP management on loopback or a trusted LAN.
$env:NITRO_HOST = if ($AllowLanManagement) { '0.0.0.0' } else { '127.0.0.1' }
$env:NITRO_PORT = '8080'
$env:HOST = $env:NITRO_HOST
$env:PORT = '8080'
$logDir = Join-Path $DataDir 'logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
# Keep one previous run. Logs are in the operator/SYSTEM-only data directory.
foreach ($name in @('server.out.log', 'server.err.log')) {
    $path = Join-Path $logDir $name
    if (Test-Path -LiteralPath $path) { Move-Item -LiteralPath $path -Destination "$path.previous" -Force }
}
$node = Join-Path $installDir 'bin\node.exe'
$entry = Join-Path $installDir 'server\index.mjs'
$process = Start-Process -FilePath $node -ArgumentList @('"' + $entry + '"') -WorkingDirectory $installDir -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput (Join-Path $logDir 'server.out.log') -RedirectStandardError (Join-Path $logDir 'server.err.log')
exit $process.ExitCode
