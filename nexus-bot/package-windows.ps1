#requires -Version 7.0
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Path $dist -Force | Out-Null
$archive = Join-Path $dist 'NexusBot-Windows.zip'
$draft = Join-Path $dist ("NexusBot-" + [guid]::NewGuid() + '.zip')

$files = [ordered]@{
    'README.md' = 'nexus-bot/docs/windows-installation.md'
    'LEIA-ME.md' = 'nexus-bot/docs/instalacao-windows.md'
    'Iniciar Bots.cmd' = 'Iniciar Bots.cmd'
    'data/cards.jsonl' = 'data/cards.jsonl'
    'rules/comprehensive_rules_full.txt' = 'rules/comprehensive_rules_full.txt'
    'nexus-bot/package.json' = 'nexus-bot/package.json'
    'nexus-bot/package-lock.json' = 'nexus-bot/package-lock.json'
    'nexus-bot/src/main/js/ui-translations.json' = 'nexus-bot/src/main/js/ui-translations.json'
}
$ws = Join-Path $PSScriptRoot 'node_modules/ws'
$lockedWs = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package-lock.json') | ConvertFrom-Json -AsHashtable).packages.'node_modules/ws'.version
$installedWs = (Get-Content -Raw -LiteralPath (Join-Path $ws 'package.json') | ConvertFrom-Json).version
if ($installedWs -ne $lockedWs) { throw "Expected ws ${lockedWs}; found ${installedWs}." }
Get-ChildItem -LiteralPath $ws -File -Recurse | ForEach-Object {
    $path = [IO.Path]::GetRelativePath($root, $_.FullName).Replace('\', '/')
    $files[$path] = $path
}
foreach ($name in 'chatgpt-multiplayer-gui.py', 'chatgpt-multiplayer.mjs', 'groq-duel.mjs', 'reference-bot.mjs', 't31-manual.mjs') {
    $path = "nexus-bot/tests/$name"
    $files[$path] = $path
}
foreach ($name in 'Adeline - Aggro (Humanos).txt', 'Ezuri - Aggro (Elfos).txt', 'Yuriko - Tempo (Ninjas).txt', 'Urza - Artifacts (Midrange).txt', 'Meren - Aristocrats (Midrange).txt', 'mono-verde-simples.txt') {
    $path = "nexus-bot/decks/$name"
    $files[$path] = $path
}
foreach ($prefix in '0122078b', '0a043113', '25de7c58', '5f02c6ec', 'c698e7e7') {
    $guide = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'guides') -Filter "$prefix*.json" -File)
    if ($guide.Count -ne 1) { throw "Expected one bundled guide for $prefix" }
    $path = "nexus-bot/guides/$($guide[0].Name)"
    $files[$path] = $path
}

Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -File -Recurse |
    Where-Object { $_.Extension -in '.mjs', '.java', '.ps1', '.md' } |
    ForEach-Object {
        $path = [IO.Path]::GetRelativePath($root, $_.FullName).Replace('\', '/')
        $files[$path] = $path
    }

try {
    $zip = [IO.Compression.ZipFile]::Open($draft, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in $files.Keys) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip, (Join-Path $root $files[$name]), $name, [IO.Compression.CompressionLevel]::Optimal
            ) | Out-Null
        }
    } finally {
        $zip.Dispose()
    }
    Move-Item -LiteralPath $draft -Destination $archive -Force
    Get-Item -LiteralPath $archive
} finally {
    if (Test-Path -LiteralPath $draft) { Remove-Item -LiteralPath $draft }
}
