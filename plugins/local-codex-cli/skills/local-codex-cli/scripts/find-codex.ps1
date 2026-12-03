[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if ([Console]::IsOutputRedirected) {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
}

# 1. PATH / globally installed codex
$cmd = Get-Command codex -ErrorAction SilentlyContinue
if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) {
  Write-Output $cmd.Source
  exit 0
}

# 2. Codex Desktop bundled binary under %LOCALAPPDATA%\OpenAI\Codex\bin
$localRoot = Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin'
if (Test-Path $localRoot) {
  $localHit = Get-ChildItem -Path $localRoot -Recurse -Filter 'codex.exe' -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if ($localHit) {
    Write-Output $localHit.FullName
    exit 0
  }
}

# 3. MSIX / Store package bundled binary
$msixHit = Get-ChildItem -Path 'C:\Program Files\WindowsApps\OpenAI.Codex_*' -Directory -ErrorAction SilentlyContinue |
  ForEach-Object {
    $candidate = Join-Path $_.FullName 'app\resources\codex.exe'
    if (Test-Path $candidate) { Get-Item $candidate }
  } |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if ($msixHit) {
  Write-Output $msixHit.FullName
  exit 0
}

Write-Error '未在本机找到 codex.exe（已检查 PATH、%LOCALAPPDATA%\OpenAI\Codex\bin 与 WindowsApps\OpenAI.Codex_*）。请先安装 Codex Desktop 或运行 npm install -g @openai/codex。'
exit 1
