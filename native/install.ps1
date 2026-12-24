# Helper ko Windows par Chrome ke sath register karta hai. install.bat se chalayen.
# Dobara chalana safe hai (update ho jata hai). Admin ki zaroorat nahi.
$ErrorActionPreference = "Stop"

$HostName = "com.amirali.yt_downloader"
$ExtensionId = "makkhffenfdomjhohgimbeclfbdcceno"
$AppDir = Join-Path $env:LOCALAPPDATA "YT Video Downloader"

# winget ke foran baad purani window me naya PATH nahi hota, is liye registry se taza parho.
$env:PATH = @(
    $env:PATH
    [Environment]::GetEnvironmentVariable("PATH", "User")
    [Environment]::GetEnvironmentVariable("PATH", "Machine")
    (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links")
) -join ";"

function Find-Python {
    foreach ($candidate in @(@("py", "-3"), @("python"), @("python3"))) {
        $command = Get-Command $candidate[0] -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $command) { continue }
        $extra = @($candidate | Select-Object -Skip 1)
        # Microsoft Store wala nakli python.exe kuch print nahi karta, is liye asal path poochho.
        try {
            $path = & $command.Source @extra -c "import sys; print(sys.executable if sys.version_info >= (3, 9) else '')" 2>$null
            if ($LASTEXITCODE -eq 0 -and $path) { return "$path".Trim() }
        } catch { }
    }
}

$missing = @()
$python = Find-Python
if (-not $python) { $missing += "winget install Python.Python.3.13" }
$toolDirs = @()
foreach ($tool in @(@("yt-dlp", "yt-dlp.yt-dlp"), @("ffmpeg", "yt-dlp.FFmpeg"), @("deno", "DenoLand.Deno"))) {
    $command = Get-Command $tool[0] -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { $toolDirs += Split-Path $command.Source } else { $missing += "winget install $($tool[1])" }
}
if ($missing) {
    Write-Host "Kuch cheezen installed nahi hain. Pehle ye chalayen, phir install.bat dobara:" -ForegroundColor Yellow
    $missing | ForEach-Object { Write-Host "  $_" }
    exit 1
}

New-Item -ItemType Directory -Force $AppDir | Out-Null
Copy-Item (Join-Path $PSScriptRoot "host.py") $AppDir -Force

# BOM ke baghair UTF-8: Chrome aur cmd dono BOM par atak jate hain.
$utf8 = New-Object System.Text.UTF8Encoding $false
$dirs = ($toolDirs | Select-Object -Unique) -join ";"
$bat = "@echo off`r`nchcp 65001 >nul`r`nset `"PATH=$dirs;%PATH%`"`r`n`"$python`" -u `"%~dp0host.py`" %*`r`n"
$batPath = Join-Path $AppDir "host.bat"
[IO.File]::WriteAllText($batPath, $bat, $utf8)

$manifestPath = Join-Path $AppDir "$HostName.json"
$manifest = [ordered]@{
    name = $HostName
    description = "YT Video Downloader helper"
    path = $batPath
    type = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifestPath, $manifest, $utf8)

$key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
New-Item -Path $key -Force | Out-Null
Set-Item -Path $key -Value $manifestPath

Write-Host "Helper register ho gaya. Ab Chrome me extension load ya reload karein." -ForegroundColor Green
