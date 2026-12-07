$ErrorActionPreference = 'Stop'

$isWin = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
$profileDir = if ($isWin -and $env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$cachePath = Join-Path $profileDir '.gemini/antigravity/plugin_data/local-colab-cli/locator-cache.json'
$fileName = if ($isWin) { 'colab.exe' } else { 'colab' }

function Read-LocatorCache {
  try {
    $data = [IO.File]::ReadAllText($cachePath) | ConvertFrom-Json -ErrorAction Stop
    if ($data -is [pscustomobject] -and $data.version -eq 1) { return $data }
  } catch {}
  return [pscustomobject]@{ version = 1 }
}

function Get-FilePath($candidate) {
  if ($candidate) {
    $item = Get-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
    if ($item -is [IO.FileInfo]) { return $item.FullName }
  }
}

function Find-Colab {
  $explicit = Get-FilePath $env:COLAB_CLI_PATH
  if ($explicit) { return $explicit }
  $cmd = Get-Command colab -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd -and [IO.File]::Exists($cmd.Source)) { return $cmd.Source }
  if ($env:UV_TOOL_BIN_DIR) {
    $candidate = Get-FilePath ([IO.Path]::Combine($env:UV_TOOL_BIN_DIR, $fileName))
    if ($candidate) { return $candidate }
  }

  $cached = (Read-LocatorCache).colabPath
  if ($cached -is [string] -and [IO.File]::Exists($cached) -and [IO.Path]::IsPathRooted($cached)) {
    return $cached
  }

  $scripts = if ($isWin) { 'Scripts' } else { 'bin' }
  $dirs = @(Join-Path $profileDir '.local/bin')
  $appDataDir = $env:APPDATA
  if (!$appDataDir -and $isWin) { $appDataDir = Join-Path $profileDir 'AppData/Roaming' }
  if ($appDataDir) { $dirs += Join-Path $appDataDir "uv/tools/google-colab-cli/$scripts" }
  $dirs += Join-Path $profileDir ".local/share/uv/tools/google-colab-cli/$scripts"
  $dirs += Join-Path $profileDir ".local/pipx/venvs/google-colab-cli/$scripts"
  if (!$isWin) { $dirs += '/usr/local/bin' }
  foreach ($dir in $dirs) {
    $candidate = Join-Path $dir $fileName
    if ([IO.File]::Exists($candidate)) { return $candidate }
  }
}

$path = Find-Colab
if (!$path) {
  Write-Error 'google-colab-cli not found. Install via: uv tool install google-colab-cli'
  exit 1
}

function Update-LocatorCache($path) {
  if ((Read-LocatorCache).colabPath -ceq $path) { return }
  $temp = "$cachePath.locator-tmp"
  $reserved = $false
  try {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($cachePath))
    # Share the Node writer's staging file so simultaneous updates merge both paths.
    for ($attempt = 0; $attempt -lt 12; $attempt++) {
      try {
        $stream = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
        $reserved = $true
        break
      } catch [IO.IOException] {
        if (![IO.File]::Exists($temp)) { continue }
        if (([DateTime]::UtcNow - [IO.File]::GetLastWriteTimeUtc($temp)).TotalSeconds -gt 60) {
          [IO.File]::Delete($temp)
        } else {
          Start-Sleep -Milliseconds 10
        }
      }
    }
    if (!$reserved) { return }
    try {
      $cache = Read-LocatorCache
      if ($cache.colabPath -ceq $path) { return }
      $cache | Add-Member -NotePropertyName colabPath -NotePropertyValue $path -Force
      $cache | Add-Member -NotePropertyName updatedAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
      $bytes = [Text.Encoding]::UTF8.GetBytes(($cache | ConvertTo-Json -Depth 100))
      $stream.Write($bytes, 0, $bytes.Length)
    } finally {
      $stream.Dispose()
    }
    if ([IO.File]::Exists($cachePath)) {
      [IO.File]::Replace($temp, $cachePath, [NullString]::Value)
    } else {
      [IO.File]::Move($temp, $cachePath)
    }
    $reserved = $false
  } catch {
    # Cache failures do not affect the resolved path.
  } finally {
    if ($reserved) {
      try { [IO.File]::Delete($temp) } catch {}
    }
  }
}

Update-LocatorCache $path
Write-Output $path
