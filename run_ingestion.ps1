param(
    [ValidateSet('sqlite', 'neon')][string]$Database = 'sqlite',
    [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\local_python.ps1"
$logs = Join-Path $PSScriptRoot 'logs'
New-Item -Path $logs -ItemType Directory -Force | Out-Null
$log = Join-Path $logs ('automation-{0:yyyy-MM}.jsonl' -f (Get-Date))
$previous = $env:CAREERLENS_DB
$code = 1
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:CAREERLENS_DB = $Database
    $pythonPath = Get-CareerLensPython
    $arguments = @('-m', 'backend.fetch_more_jobs', '--summary-only')
    if ($VerifyOnly) { $arguments += '--verify-only' }
    # In Windows PowerShell a warning on stderr can otherwise abort a successful run.
    $ErrorActionPreference = 'Continue'
    $line = & $pythonPath @arguments 2>$null
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    $result = $line | ConvertFrom-Json
    if (-not $result.status) { throw 'Missing execution result' }
} catch {
    $code = 1
    $result = @{status='FAILED'; error='No execution summary. Check Python, dependencies and database settings.'}
} finally {
    $env:CAREERLENS_DB = $previous
    Pop-Location
}
$record = [ordered]@{
    timestamp = [DateTimeOffset]::Now.ToString('o')
    database = $Database
    verifyOnly = [bool]$VerifyOnly
    exitCode = $code
    result = $result
} | ConvertTo-Json -Compress -Depth 4
Add-Content -LiteralPath $log -Value $record -Encoding UTF8
Write-Output $record
exit $code
