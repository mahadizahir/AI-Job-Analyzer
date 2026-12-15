function Get-CareerLensPython {
    $candidates = @(
        (Join-Path $PSScriptRoot '.venv\Scripts\python.exe')
        (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python314\python.exe')
        (Get-Command python.exe -ErrorAction SilentlyContinue).Source
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    throw 'Install Python and create .venv as described in README.md.'
}
