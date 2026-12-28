#Requires -Version 7.0

$ErrorActionPreference = 'Stop'
$javac = (Get-Command javac.exe -CommandType Application | Select-Object -First 1).Source
$java = Join-Path (Split-Path -LiteralPath $javac) 'java.exe'
$project = Split-Path -LiteralPath $PSScriptRoot
$jar = Join-Path $project 'build/nexus-bot.jar'
$scratch = [System.IO.Directory]::CreateTempSubdirectory('nexus-bot-credential-test-').FullName

try {
    & $javac --release 17 -encoding UTF-8 -cp $jar -d $scratch (Join-Path $PSScriptRoot 'WindowsCredentialStoreTest.java')
    if ($LASTEXITCODE -ne 0) {
        throw 'A compilação do teste de credenciais falhou.'
    }

    $launch = [System.Diagnostics.ProcessStartInfo]::new($java)
    $launch.UseShellExecute = $false
    $launch.RedirectStandardOutput = $true
    $launch.RedirectStandardError = $true
    $launch.Environment['TEMP'] = $scratch
    $launch.Environment['TMP'] = $scratch
    [void]$launch.Environment.Remove('_JAVA_OPTIONS')
    foreach ($argument in '-XX:-UsePerfData', '-cp', "$jar;$scratch", 'nexusbot.WindowsCredentialStoreTest', $project, $scratch) {
        $launch.ArgumentList.Add($argument)
    }

    $process = [System.Diagnostics.Process]::Start($launch)
    try {
        $outputTask = $process.StandardOutput.ReadToEndAsync()
        $errorTask = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0 -or $outputTask.Result.Trim() -cne 'Teste do Gerenciador de Credenciais aprovado.' -or
            $errorTask.Result.Length -ne 0) {
            throw 'O teste do Gerenciador de Credenciais falhou ou produziu saída inesperada.'
        }
        Write-Host $outputTask.Result.Trim()
    } finally {
        $process.Dispose()
    }
} finally {
    $expectedRoot = (Resolve-Path -LiteralPath ([System.IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\')
    $resolvedScratch = (Resolve-Path -LiteralPath $scratch).ProviderPath
    if ($resolvedScratch -eq $scratch -and (Split-Path -LiteralPath $resolvedScratch) -eq $expectedRoot) {
        Remove-Item -LiteralPath $resolvedScratch -Recurse -Force
    }
}
