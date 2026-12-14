# powershell -ExecutionPolicy Bypass -File .\start_project.ps1
$ErrorActionPreference = 'Stop'
$pythonPath = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python314\python.exe'

function Test-CareerLensService {
    param([int]$Port, [string]$Path, [string]$Marker)

    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if ($Port -notin $listeners.Port) { return $false }

    $url = "http://127.0.0.1:$Port"
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "$url$Path" -TimeoutSec 5 -MaximumRedirection 0
        if ($response.Content.Contains($Marker)) {
            if ($Port -eq 5174) {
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

$backendRunning = Test-CareerLensService 8010 '/openapi.json' '/automation/stats'
$frontendRunning = Test-CareerLensService 5174 '/src/App.jsx' 'Automation Centre'

if (-not $backendRunning) {
    Start-Process powershell -WorkingDirectory $PSScriptRoot -ArgumentList "-NoExit", "-Command", "`$env:CAREERLENS_LOCAL_UI='1'; & '$pythonPath' -m uvicorn backend.main:app --host 127.0.0.1 --port 8010 --no-proxy-headers --reload"
}

if (-not $frontendRunning) {
    Start-Process powershell -WorkingDirectory (Join-Path $PSScriptRoot 'frontend') -ArgumentList "-NoExit", "-Command", "if (Get-Command fnm -ErrorAction SilentlyContinue) { fnm env --shell powershell | Out-String | Invoke-Expression; fnm use 24 }; npm.cmd run dev -- --host 127.0.0.1 --port 5174 --strictPort --force"
}

Write-Host 'Open http://127.0.0.1:5174 once both services are ready.'
