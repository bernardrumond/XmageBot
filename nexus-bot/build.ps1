#Requires -Version 7.0

$ErrorActionPreference = 'Stop'

$javac = (Get-Command javac.exe -CommandType Application | Select-Object -First 1).Source
$jdkBin = Split-Path -LiteralPath $javac
$jar = Join-Path $jdkBin 'jar.exe'
$java = Join-Path $jdkBin 'java.exe'

$sourceRoot = Join-Path $PSScriptRoot 'src/main/java'
$sources = @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Filter '*.java' |
    Sort-Object FullName | Select-Object -ExpandProperty FullName)
if ($sources.Count -eq 0) {
    throw 'Nenhum arquivo Java foi encontrado.'
}

$buildRoot = Join-Path $PSScriptRoot 'build'
if (-not (Test-Path -LiteralPath $buildRoot -PathType Container)) {
    New-Item -Path $buildRoot -ItemType Directory | Out-Null
}
$staging = Join-Path $buildRoot ('compile-' + [guid]::NewGuid().ToString('N'))
$classes = Join-Path $staging 'classes'
$stagedJar = Join-Path $staging 'nexus-bot.jar'
$outputJar = Join-Path $buildRoot 'nexus-bot.jar'

try {
    New-Item -Path $classes -ItemType Directory -Force | Out-Null
    & $javac --release 17 -encoding UTF-8 -d $classes @sources
    if ($LASTEXITCODE -ne 0) {
        throw "javac encerrou com código $LASTEXITCODE."
    }

    $resourceRoot = Join-Path $PSScriptRoot 'src/main/resources'
    foreach ($resource in Get-ChildItem -LiteralPath $resourceRoot -Recurse -File) {
        $relativePath = [System.IO.Path]::GetRelativePath($resourceRoot, $resource.FullName)
        $destination = Join-Path $classes $relativePath
        [void][System.IO.Directory]::CreateDirectory((Split-Path -LiteralPath $destination))
        Copy-Item -LiteralPath $resource.FullName -Destination $destination
    }

    $archiveEntries = foreach ($class in Get-ChildItem -LiteralPath $classes -Recurse -File | Sort-Object FullName) {
        '-C'
        $classes
        [System.IO.Path]::GetRelativePath($classes, $class.FullName)
    }
    & $jar '-J-Duser.timezone=UTC' --create --file $stagedJar --main-class nexusbot.Main '--date=2000-01-01T00:00:00Z' @archiveEntries
    if ($LASTEXITCODE -ne 0) {
        throw "jar encerrou com código $LASTEXITCODE."
    }

    & (Join-Path $PSScriptRoot 'tests/SmokeTest.ps1') -Java $java -JarPath $stagedJar
    [System.IO.File]::Move($stagedJar, $outputJar, $true)
    Write-Host "Compilado em $outputJar"
} finally {
    if (Test-Path -LiteralPath $staging -PathType Container) {
        $resolvedStaging = (Resolve-Path -LiteralPath $staging).ProviderPath
        if ($resolvedStaging -eq $staging -and (Split-Path -LiteralPath $resolvedStaging) -eq $buildRoot) {
            Remove-Item -LiteralPath $resolvedStaging -Recurse -Force
        }
    }
}
