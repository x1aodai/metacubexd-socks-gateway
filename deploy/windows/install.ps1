# Run elevated only after the local package has been built and validated.
param(
    [Parameter(Mandatory = $true)][string]$PackageDir,
    [Parameter(Mandatory = $true)][string]$OperatorSid,
    [string]$InstallDir = 'D:\Apps\SOCKSGateway',
    [string]$DataDir = 'D:\Projects\SOCKSGateway\data'
)
$ErrorActionPreference = 'Stop'
$taskName = 'SOCKS Gateway'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this installer as administrator.' }
if ($OperatorSid -notmatch '^S-1-(?:5-21|12-1)-\d+-\d+-\d+-\d+$') { throw 'Invalid operator SID.' }
[void][Security.Principal.SecurityIdentifier]::new($OperatorSid)
foreach ($path in @($PackageDir, $InstallDir, $DataDir)) {
    if (-not [IO.Path]::IsPathRooted($path) -or $path.StartsWith('\\') -or $path.Contains('"')) { throw 'Use absolute local paths without quotes.' }
    $drive = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + [IO.Path]::GetPathRoot($path).TrimEnd('\') + "'")
    if ($drive.DriveType -ne 3 -or $drive.FileSystem -ne 'NTFS') { throw 'Startup requires local NTFS storage.' }
}
if ((Test-Path -LiteralPath $InstallDir) -or (Test-Path -LiteralPath $DataDir)) { throw 'Destination already exists; preserve it and use the documented upgrade procedure.' }
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { throw 'Task already exists.' }
foreach ($relative in @('bin\node.exe', 'bin\mihomo.exe', 'server\index.mjs', 'ui\index.html', 'scripts\run.ps1', 'routing-rules.yaml', 'Country.mmdb', 'GeoSite.dat')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PackageDir $relative) -PathType Leaf)) { throw "Package is missing $relative" }
}
foreach ($port in @(8080, 9090, 10001, 10003, 10009)) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, $port)
    try { $listener.Start() } finally { $listener.Stop() }
}

function Set-PrivateDirectory([string]$Path, [Security.AccessControl.FileSystemRights]$OperatorRights) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @('S-1-5-18', 'S-1-5-32-544', $OperatorSid)) {
        $rights = if ($sid -eq $OperatorSid) { $OperatorRights } else { [Security.AccessControl.FileSystemRights]::FullControl }
        $rule = [Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid), $rights, 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

# Executable code is administrator-owned because the task runs as SYSTEM.
Set-PrivateDirectory $InstallDir ([Security.AccessControl.FileSystemRights]::ReadAndExecute)
Set-PrivateDirectory $DataDir ([Security.AccessControl.FileSystemRights]::Modify)
foreach ($folder in @('bin', 'server', 'ui', 'scripts', 'licenses')) {
    Copy-Item -LiteralPath (Join-Path $PackageDir $folder) -Destination $InstallDir -Recurse
}
Copy-Item -LiteralPath (Join-Path $PackageDir 'README.zh-CN.md') -Destination $InstallDir
Copy-Item -LiteralPath (Join-Path $PackageDir 'SHA256SUMS.txt') -Destination $InstallDir
foreach ($file in @('routing-rules.yaml', 'Country.mmdb', 'GeoSite.dat')) {
    Copy-Item -LiteralPath (Join-Path $PackageDir $file) -Destination $DataDir
}
$secretDir = Join-Path $DataDir 'secrets'
New-Item -ItemType Directory -Path $secretDir | Out-Null
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    foreach ($name in @('admin_password', 'gateway_master_key', 'clash_secret')) {
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        [IO.File]::WriteAllText((Join-Path $secretDir $name), [Convert]::ToBase64String($bytes), [Text.UTF8Encoding]::new($false))
    }
} finally { $rng.Dispose() }

$runner = Join-Path $InstallDir 'scripts\run.ps1'
# SYSTEM does not inherit the operator's CurrentUser execution policy.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}" -DataDir "{1}"' -f $runner, $DataDir) -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$account = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $account -Description 'Authenticated LAN SOCKS gateway. Starts before Windows login; management stays on loopback.' | Out-Null

# Only the requested entry is reachable from the local subnet. Exit ports remain
# local-only unless the operator deliberately adds another firewall rule.
New-NetFirewallRule -Name 'SOCKSGateway-LAN-10001' -DisplayName 'SOCKS Gateway - LAN entry 10001' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 10001 -RemoteAddress LocalSubnet -Profile Private -Program (Join-Path $InstallDir 'bin\mihomo.exe') | Out-Null
New-NetFirewallRule -Name 'SOCKSGateway-Block-IPv6' -DisplayName 'SOCKS Gateway - block IPv6 SOCKS' -Direction Inbound -Action Block -Protocol TCP -LocalPort '10001-10010' -RemoteAddress '::/1','8000::/1' -Profile Any -Program (Join-Path $InstallDir 'bin\mihomo.exe') | Out-Null
New-NetFirewallRule -Name 'SOCKSGateway-Block-UDP' -DisplayName 'SOCKS Gateway - block UDP SOCKS' -Direction Inbound -Action Block -Protocol UDP -LocalPort '10001-10010' -Profile Any -Program (Join-Path $InstallDir 'bin\mihomo.exe') | Out-Null
Start-ScheduledTask -TaskName $taskName
$healthy = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8080/api/control/health' -TimeoutSec 2
        if ($response.StatusCode -eq 200) { $healthy = $true; break }
    } catch { Start-Sleep -Seconds 1 }
}
$result = @{ task = $taskName; healthy = $healthy; installDir = $InstallDir; dataDir = $DataDir }
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $DataDir 'installation-result.json') -Encoding UTF8
if (-not $healthy) { throw 'Installed, but health check failed. Check the private logs directory; data has been preserved.' }
Write-Output 'Installed and healthy. Management: http://127.0.0.1:8080'
