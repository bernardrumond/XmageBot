param([Parameter(Mandatory)][ValidateSet('protect', 'unprotect', 'open')][string] $Operation)

$ErrorActionPreference = 'Stop'

try {
    $inputStream = [Console]::OpenStandardInput()
    $buffer = New-Object IO.MemoryStream
    $inputStream.CopyTo($buffer)
    [byte[]] $inputBytes = $buffer.ToArray()

    if ($Operation -eq 'open') {
        $url = [uri] [Text.Encoding]::UTF8.GetString($inputBytes)
        if ($url.Scheme -ne 'https' -or $url.Host -ne 'auth.openai.com' -or !$url.IsDefaultPort -or
            $url.AbsolutePath -cne '/api/accounts/authorize' -or $url.UserInfo -or $url.Fragment) {
            exit 1
        }
        $launch = New-Object Diagnostics.ProcessStartInfo
        $launch.FileName = $url.AbsoluteUri
        $launch.UseShellExecute = $true
        [void] [Diagnostics.Process]::Start($launch)
        exit 0
    }

    Add-Type -AssemblyName System.Security
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    [byte[]] $entropy = [Text.Encoding]::ASCII.GetBytes('NexusBot/ChatGPTPlan/v1')
    if ($Operation -eq 'protect') {
        $result = [Security.Cryptography.ProtectedData]::Protect($inputBytes, $entropy, $scope)
    } else {
        $result = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $entropy, $scope)
    }
    [Console]::OpenStandardOutput().Write($result, 0, $result.Length)
    exit 0
} catch {
    exit 1
} finally {
    if ($inputBytes) { [Array]::Clear($inputBytes, 0, $inputBytes.Length) }
    if ($result) { [Array]::Clear($result, 0, $result.Length) }
    if ($buffer) { $buffer.Dispose() }
}
