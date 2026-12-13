# Packages the extension for the Chrome Web Store: dist/feedharvest-<version>.zip
# (Builds the zip by hand so entry paths use "/" - Compress-Archive on Windows
#  PowerShell 5.1 writes "\" which the Web Store can reject.)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$files = @("manifest.json", "background.js", "content.js", "sidepanel.html", "sidepanel.css", "sidepanel.js") +
         (Get-ChildItem icons -File | ForEach-Object { "icons/" + $_.Name })

New-Item -ItemType Directory -Force dist | Out-Null
$zipPath = Join-Path $PSScriptRoot "dist/feedharvest-$version.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath }

$zip = [IO.Compression.ZipFile]::Open($zipPath, "Create")
try {
    foreach ($f in $files) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $PSScriptRoot $f), $f, "Optimal") | Out-Null
    }
} finally { $zip.Dispose() }
Write-Host "Built $zipPath"
