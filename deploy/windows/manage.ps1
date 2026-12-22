param([ValidateSet('Start', 'Stop', 'Restart', 'Status')][string]$Action = 'Status')
$ErrorActionPreference = 'Stop'
$taskName = 'SOCKS Gateway'
$task = Get-ScheduledTask -TaskName $taskName
if ($Action -in @('Stop', 'Restart')) {
    Stop-ScheduledTask -TaskName $taskName
    # Task Scheduler normally terminates its process tree. Check only this
    # installation's private executables to remove an orphan after a hard stop.
    $installDir = Split-Path -Parent $PSScriptRoot
    $executables = @((Join-Path $installDir 'bin\node.exe'), (Join-Path $installDir 'bin\mihomo.exe'))
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -in $executables } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}
if ($Action -in @('Start', 'Restart')) { Start-ScheduledTask -TaskName $taskName }
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object LastRunTime,LastTaskResult
