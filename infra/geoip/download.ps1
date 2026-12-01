# Downloads the free DB-IP "IP to City Lite" database (MMDB, CC BY 4.0) to
# infra/geoip/dbip-city-lite.mmdb. DB-IP publishes a new file every month;
# re-run monthly and restart the server. Falls back to the previous month's
# file when the current one is not published yet (404).
#
# Attribution (required by the licence): "IP Geolocation by DB-IP" - https://db-ip.com
#   powershell -ExecutionPolicy Bypass -File infra/geoip/download.ps1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$dir = $PSScriptRoot
$out = Join-Path $dir 'dbip-city-lite.mmdb'
$tmp = "$out.download.gz"
$now = (Get-Date).ToUniversalTime()
$months = @($now.ToString('yyyy-MM'), $now.AddMonths(-1).ToString('yyyy-MM'))

$got = $null
foreach ($m in $months) {
    $url = "https://download.db-ip.com/free/dbip-city-lite-$m.mmdb.gz"
    Write-Host "downloading $url"
    try {
        Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
        $got = $m
        break
    } catch {
        Write-Host "  not available ($m)"
    }
}
if (-not $got) { Remove-Item -ErrorAction SilentlyContinue $tmp; throw 'no DB-IP City Lite file found' }

try {
    $in = [System.IO.File]::OpenRead($tmp)
    $gz = New-Object System.IO.Compression.GZipStream($in, [System.IO.Compression.CompressionMode]::Decompress)
    $dst = [System.IO.File]::Create("$out.tmp")
    $gz.CopyTo($dst)
} finally {
    if ($dst) { $dst.Dispose() }
    if ($gz) { $gz.Dispose() }
    if ($in) { $in.Dispose() }
}
Move-Item -Force "$out.tmp" $out
Remove-Item -ErrorAction SilentlyContinue $tmp
Write-Host "wrote $out ($got, $((Get-Item $out).Length) bytes)"
Write-Host 'IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0'
