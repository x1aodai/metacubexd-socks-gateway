# Complete the already-created installation without replacing its data/secrets.
param(
    [string]$InstallDir = 'D:\Apps\SOCKSGateway',
    [string]$DataDir = 'D:\Projects\SOCKSGateway\data'
)
$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this script as administrator.' }
$task = Get-ScheduledTask -TaskName 'SOCKS Gateway'
$runner = Join-Path $InstallDir 'scripts\run.ps1'
if (-not $task.Actions.Arguments.Contains($runner) -or -not $task.Actions.Arguments.Contains($DataDir)) { throw 'Unexpected task paths; no changes made.' }
if ($task.Principal.UserId -notin @('SYSTEM','S-1-5-18') -or @($task.Actions).Count -ne 1) { throw 'Unexpected task identity or actions; no changes made.' }
foreach ($path in @($InstallDir, $DataDir)) {
    if (-not [IO.Path]::IsPathRooted($path) -or $path.StartsWith('\\') -or $path.Contains('"')) { throw 'Use absolute local paths without quotes.' }
}
$binary = Join-Path $InstallDir 'bin\mihomo.exe'
$node = Join-Path $InstallDir 'bin\node.exe'
foreach ($required in @($runner,$binary,$node,(Join-Path $DataDir 'secrets\gateway_master_key'))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'Incomplete installation; preserve existing files.' }
}
if (-not (Get-NetFirewallRule -Name 'SOCKSGateway-LAN-10001' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name 'SOCKSGateway-LAN-10001' -DisplayName 'SOCKS Gateway - LAN entry 10001' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 10001 -RemoteAddress LocalSubnet -Profile Private -Program $binary | Out-Null
}
if (-not (Get-NetFirewallRule -Name 'SOCKSGateway-Block-IPv6' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name 'SOCKSGateway-Block-IPv6' -DisplayName 'SOCKS Gateway - block IPv6 SOCKS' -Direction Inbound -Action Block -Protocol TCP -LocalPort '10001-10010' -RemoteAddress '::/1','8000::/1' -Profile Any -Program $binary | Out-Null
}
if (-not (Get-NetFirewallRule -Name 'SOCKSGateway-Block-UDP' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name 'SOCKSGateway-Block-UDP' -DisplayName 'SOCKS Gateway - block UDP SOCKS' -Direction Inbound -Action Block -Protocol UDP -LocalPort '10001-10010' -Profile Any -Program $binary | Out-Null
}
# Stop only this installation before transferring it from a user-run preview
# to the SYSTEM task. Preserve all configuration and generated credentials.
Stop-ScheduledTask -TaskName 'SOCKS Gateway'
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -in @($node,$binary) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
# Scope RemoteSigned to this process; leave global and user policies unchanged.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}" -DataDir "{1}"' -f $runner, $DataDir) -WorkingDirectory $InstallDir
Set-ScheduledTask -TaskName 'SOCKS Gateway' -Action $action | Out-Null
Start-Sleep -Seconds 1
Start-ScheduledTask -TaskName 'SOCKS Gateway'
$healthy = $false
for ($i=0; $i -lt 30; $i++) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8080/api/control/health' -TimeoutSec 2
        if ($response.StatusCode -eq 200) { $healthy = $true; break }
    } catch { Start-Sleep -Seconds 1 }
}
$task = Get-ScheduledTask -TaskName 'SOCKS Gateway'
$taskResult = (Get-ScheduledTaskInfo -TaskName 'SOCKS Gateway').LastTaskResult
@{ healthy=$healthy; taskState=[string]$task.State; lastTaskResult=$taskResult; startupTrigger=$task.Triggers[0].CimClass.CimClassName; systemAccount=($task.Principal.UserId -in @('SYSTEM','S-1-5-18')) } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $DataDir 'installation-result.json') -Encoding UTF8
if (-not $healthy -or $task.State -ne 'Running') { throw "Task is not healthy (state=$($task.State), result=$taskResult); inspect the private logs and Windows PowerShell event log. Data was preserved." }
Write-Output 'SYSTEM startup task is running; management is healthy at http://127.0.0.1:8080.'
