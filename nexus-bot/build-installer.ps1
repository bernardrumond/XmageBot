#Requires -Version 7.0
$ErrorActionPreference = 'Stop'

$framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
if (-not (Test-Path -LiteralPath (Join-Path $framework 'csc.exe'))) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319'
}
$compiler = Join-Path $framework 'csc.exe'
$archive = & (Join-Path $PSScriptRoot 'package-windows.ps1')
$dist = Join-Path $PSScriptRoot 'dist'
$output = Join-Path $dist 'NexusBot-Setup.exe'
$draft = Join-Path $dist ('NexusBot-Setup-' + [guid]::NewGuid().ToString('N') + '.exe')
try {
    & $compiler /nologo /target:winexe /optimize+ `
        /reference:System.Windows.Forms.dll /reference:System.IO.Compression.FileSystem.dll /reference:Microsoft.CSharp.dll `
        "/resource:$($archive.FullName),NexusBot.Windows.zip" "/out:$draft" `
        (Join-Path $PSScriptRoot 'setup/WindowsInstaller.cs')
    if ($LASTEXITCODE -ne 0) { throw "Installer compilation exited with code $LASTEXITCODE." }
    [IO.File]::Move($draft, $output, $true)
    Get-Item -LiteralPath $output
} finally {
    if (Test-Path -LiteralPath $draft) { Remove-Item -LiteralPath $draft }
}
