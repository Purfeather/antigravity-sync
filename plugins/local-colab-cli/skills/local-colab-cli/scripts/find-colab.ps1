$ErrorActionPreference = 'Stop'

if ($env:COLAB_CLI_PATH -and (Test-Path -LiteralPath $env:COLAB_CLI_PATH)) {
  Write-Output $env:COLAB_CLI_PATH
  exit 0
}

$cmd = Get-Command colab -ErrorAction SilentlyContinue
if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) {
  Write-Output $cmd.Source
  exit 0
}

$candidates = @(
  'F:\AIToolKit\bin\colab.exe',
  (Join-Path $env:USERPROFILE '.local\bin\colab.exe')
)
if ($env:UV_TOOL_BIN_DIR) {
  $candidates += (Join-Path $env:UV_TOOL_BIN_DIR 'colab.exe')
}
if ($env:APPDATA) {
  $candidates += (Join-Path $env:APPDATA 'uv\tools\google-colab-cli\Scripts\colab.exe')
}
$candidates += (Join-Path $env:USERPROFILE '.local\pipx\venvs\google-colab-cli\Scripts\colab.exe')

foreach ($candidate in $candidates) {
  if ($candidate -and (Test-Path -LiteralPath $candidate)) {
    Write-Output $candidate
    exit 0
  }
}

Write-Error 'google-colab-cli (colab.exe) not found. Install via: uv tool install google-colab-cli'
exit 1
