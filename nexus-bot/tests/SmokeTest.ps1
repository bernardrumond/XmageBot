param(
    [Parameter(Mandatory)]
    [string] $Java,

    [Parameter(Mandatory)]
    [string] $JarPath
)

$ErrorActionPreference = 'Stop'

$output = @(& $Java -jar $JarPath)
if ($LASTEXITCODE -ne 0) {
    throw "O JAR encerrou com código $LASTEXITCODE."
}
if ($output.Count -ne 1 -or $output[0] -cne 'Nexus Bot') {
    throw 'A saída do JAR não corresponde à identificação esperada.'
}

Write-Host 'Teste de inicialização aprovado.'
