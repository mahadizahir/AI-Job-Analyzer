#powershell -ExecutionPolicy Bypass -File .\start_project.ps1
#powershell -ExecutionPolicy Bypass -File .\start_project.ps1
param([ValidateSet('sqlite', 'neon')][string]$Database = 'sqlite')
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\local_python.ps1"
$pythonPath = Get-CareerLensPython
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
if (-not (Test-Path "$PSScriptRoot\frontend\node_modules\vite")) {
    throw 'Run npm.cmd ci --prefix frontend first.'
}
function Test-CareerLensService {
    param([int]$Port, [string]$Path, [string]$Marker)

    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if ($Port -notin $listeners.Port) { return $false }

    $url = "http://127.0.0.1:$Port"
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "$url$Path" -TimeoutSec 5 -MaximumRedirection 0
        if ($response.Content.Contains($Marker)) {
            if ($Port -eq 5173) {
                $entry = Invoke-WebRequest -UseBasicParsing -Uri "$url/src/main.jsx" -TimeoutSec 10
                $module = [regex]::Match($entry.Content, '/node_modules/\.vite/[^"''\s]*react-dom_client\.js[^"''\s]*').Value
                if ($module) {
                    Invoke-WebRequest -UseBasicParsing -Uri "$url$module" -TimeoutSec 10 | Out-Null
                }
            }
            Write-Host "Reusing CareerLens at $url"
            return $true
        }
    } catch {
        Write-Warning "Could not verify $url$Path"
    }
    throw "Port $Port is occupied. Wait for startup to finish or check the process using that port. No process was stopped."
}

$backendRunning = Test-CareerLensService 8000 '/openapi.json' '/automation/stats'
$frontendRunning = Test-CareerLensService 5173 '/src/App.jsx' 'Automation Centre'


if (-not $backendRunning) {
    & $pythonPath -c "import fastapi, uvicorn, sqlalchemy, dotenv, pypdf, openai, multipart, requests, importlib.util; assert importlib.util.find_spec('sentence_transformers')"
    if ($LASTEXITCODE) { throw 'Install requirements.txt with the project interpreter.' }
    $env:CAREERLENS_DB = $Database
    $env:CAREERLENS_LOCAL_UI = '1'
    $server = Start-Process -FilePath $pythonPath -WorkingDirectory $PSScriptRoot -PassThru -ArgumentList '-m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers'
    for ($i = 0; $i -lt 120; $i++) {
        if ($server.HasExited) { throw 'FastAPI exited during startup. Run the manual command in README.md to inspect errors.' }
        if (Test-CareerLensService 8000 '/openapi.json' '/automation/stats') { break }
        Start-Sleep -Seconds 1
    }
    if ($i -eq 120) { throw 'FastAPI startup timed out.' }
} else {
    Write-Host 'Using the running API with its existing database settings. Restart it to change providers.'
}

if (-not $frontendRunning) {
    Start-Process -FilePath $npm -WorkingDirectory (Join-Path $PSScriptRoot 'frontend') -ArgumentList 'run dev -- --host 127.0.0.1 --port 5173 --strictPort'
}
Write-Host 'Open http://localhost:5173 and http://localhost:8000/docs'
