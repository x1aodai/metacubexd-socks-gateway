param(
    [Parameter(Mandatory = $true)][string]$OutputDir,
    [Parameter(Mandatory = $true)][string]$NodeBinary,
    [Parameter(Mandatory = $true)][string]$MihomoBinary,
    [Parameter(Mandatory = $true)][string]$GeoDataDir
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not [IO.Path]::IsPathRooted($OutputDir)) { throw 'Use an absolute package path.' }
if (Test-Path -LiteralPath $OutputDir) { throw 'Package directory already exists; choose a new output directory.' }
foreach ($path in @($NodeBinary, $MihomoBinary, (Join-Path $root 'apps\server\.output\server\index.mjs'), (Join-Path $root 'packages\ui\.output\public\index.html'), (Join-Path $GeoDataDir 'country.mmdb'), (Join-Path $GeoDataDir 'geosite.dat'))) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Missing runtime, build output or geo data.' }
}
New-Item -ItemType Directory -Path (Join-Path $OutputDir 'bin'),(Join-Path $OutputDir 'scripts'),(Join-Path $OutputDir 'licenses\mihomo') -Force | Out-Null
Copy-Item -LiteralPath $NodeBinary -Destination (Join-Path $OutputDir 'bin\node.exe')
Copy-Item -LiteralPath $MihomoBinary -Destination (Join-Path $OutputDir 'bin\mihomo.exe')
Copy-Item -LiteralPath (Join-Path $root 'apps\server\.output\server') -Destination $OutputDir -Recurse
Copy-Item -LiteralPath (Join-Path $root 'packages\ui\.output\public') -Destination (Join-Path $OutputDir 'ui') -Recurse
foreach ($name in @('run.ps1','manage.ps1','install.ps1')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $OutputDir 'scripts') }
Copy-Item -LiteralPath (Join-Path $root 'deploy\routing-rules.example.yaml') -Destination (Join-Path $OutputDir 'routing-rules.yaml')
Copy-Item -LiteralPath (Join-Path $GeoDataDir 'country.mmdb') -Destination (Join-Path $OutputDir 'Country.mmdb')
Copy-Item -LiteralPath (Join-Path $GeoDataDir 'geosite.dat') -Destination (Join-Path $OutputDir 'GeoSite.dat')
foreach ($name in @('LICENSE','NOTICE')) { Copy-Item -LiteralPath (Join-Path $root $name) -Destination (Join-Path $OutputDir 'licenses') }
foreach ($name in @('LICENSE','SOURCE.md')) { Copy-Item -LiteralPath (Join-Path $root "third_party\mihomo\$name") -Destination (Join-Path $OutputDir 'licenses\mihomo') }
Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $NodeBinary) 'LICENSE') -Destination (Join-Path $OutputDir 'licenses\NODE-LICENSE')
Copy-Item -LiteralPath (Join-Path $root 'docs\windows-routing.zh-CN.md') -Destination (Join-Path $OutputDir 'README.zh-CN.md')
Get-ChildItem -LiteralPath $OutputDir -File -Recurse | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $relative = $_.FullName.Substring($OutputDir.TrimEnd('\').Length + 1)
    "$hash  $relative"
} | Set-Content -LiteralPath (Join-Path $OutputDir 'SHA256SUMS.txt') -Encoding UTF8
Write-Output "Package ready: $OutputDir"
