# 서버가 없으면 숨긴 창으로 켜고, Edge 앱 창을 연다
$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:4317'

function Get-PrdHealth { try { (Invoke-RestMethod "$url/api/health" -TimeoutSec 2).app } catch { $null } }
function Show-PrdError($message) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($message, 'PRD 회의실') | Out-Null
  exit 1
}

if ((Get-PrdHealth) -ne 'prd-maker') {
  if (Get-NetTCPConnection -LocalPort 4317 -State Listen -ErrorAction SilentlyContinue) {
    Show-PrdError '다른 프로그램이 4317 포트를 쓰고 있습니다.'
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Show-PrdError 'Node.js를 찾을 수 없습니다.' }
  Start-Process node -ArgumentList '"src/server.js"' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
  for ($i = 0; $i -lt 50 -and (Get-PrdHealth) -ne 'prd-maker'; $i++) { Start-Sleep -Milliseconds 200 }
  if ((Get-PrdHealth) -ne 'prd-maker') { Show-PrdError '서버를 켜지 못했습니다. 터미널에서 npm start 로 오류를 확인해 주세요.' }
}

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if ($edge) { Start-Process $edge -ArgumentList "--app=$url", '--window-size=1100,760' } else { Start-Process $url }
