param(
  [switch]$ForceConfig
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetConfigDir = Join-Path $env:USERPROFILE ".gemini\config"
$TargetPluginsDir = Join-Path $TargetConfigDir "plugins"

if (-not (Test-Path $TargetPluginsDir)) {
  New-Item -ItemType Directory -Path $TargetPluginsDir -Force | Out-Null
}

Write-Host "Syncing plugins to $TargetPluginsDir ..."
$PluginDirs = Get-ChildItem -Path (Join-Path $RepoRoot "plugins") -Directory
foreach ($p in $PluginDirs) {
  $dest = Join-Path $TargetPluginsDir $p.Name
  robocopy $p.FullName $dest /E /XD node_modules .git /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  Write-Host "  [OK] $($p.Name)"
}

$SrcMcp = Join-Path $RepoRoot "config\mcp_config.json"
$DstMcp = Join-Path $TargetConfigDir "mcp_config.json"
if ((Test-Path $SrcMcp) -and ($ForceConfig -or -not (Test-Path $DstMcp))) {
  Copy-Item $SrcMcp $DstMcp -Force
  Write-Host "  [OK] mcp_config.json"
} else {
  Write-Host "  [SKIP] mcp_config.json already exists (use -ForceConfig to overwrite)"
}

Write-Host "`nChecking npm dependencies..."
$PkgFiles = Get-ChildItem -Path $TargetPluginsDir -Recurse -Filter "package.json" | Where-Object { $_.FullName -notmatch "\\node_modules\\" }
foreach ($pkg in $PkgFiles) {
  $dir = $pkg.DirectoryName
  if (-not (Test-Path (Join-Path $dir "node_modules"))) {
    Write-Host "  Installing dependencies in $dir ..."
    Push-Location $dir
    npm install --omit=dev
    Pop-Location
  }
}

Write-Host "`nDone! Please restart Antigravity to apply changes."
