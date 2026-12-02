param(
  [switch]$ForceConfig
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetConfigDir = Join-Path $env:USERPROFILE ".gemini\config"
$TargetPluginsDir = Join-Path $TargetConfigDir "plugins"
$TargetAntigravityDir = Join-Path $env:USERPROFILE ".gemini\antigravity"

if (-not (Test-Path $TargetPluginsDir)) {
  New-Item -ItemType Directory -Path $TargetPluginsDir -Force | Out-Null
}

Write-Host "Syncing plugins to $TargetPluginsDir ..."
$PluginDirs = Get-ChildItem -Path (Join-Path $RepoRoot "plugins") -Directory
foreach ($p in $PluginDirs) {
  $dest = Join-Path $TargetPluginsDir $p.Name
  robocopy $p.FullName $dest /MIR /XD node_modules .git /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  Write-Host "  [OK] $($p.Name)"
}

$RepoSkillsDir = Join-Path $RepoRoot "skills"
$TargetSkillsDir = Join-Path $TargetConfigDir "skills"
if (Test-Path $RepoSkillsDir) {
  if (-not (Test-Path $TargetSkillsDir)) {
    New-Item -ItemType Directory -Path $TargetSkillsDir -Force | Out-Null
  }
  Write-Host "`nSyncing skills to $TargetSkillsDir ..."
  $SkillDirs = Get-ChildItem -Path $RepoSkillsDir -Directory
  foreach ($s in $SkillDirs) {
    $dest = Join-Path $TargetSkillsDir $s.Name
    robocopy $s.FullName $dest /MIR /XD node_modules .git /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
    Write-Host "  [OK] $($s.Name)"
  }
}

$SrcMcp = Join-Path $RepoRoot "config\mcp_config.json"
$DstMcp = Join-Path $TargetConfigDir "mcp_config.json"
if ((Test-Path $SrcMcp) -and ($ForceConfig -or -not (Test-Path $DstMcp))) {
  Copy-Item $SrcMcp $DstMcp -Force
  Write-Host "  [OK] mcp_config.json"
} else {
  Write-Host "  [SKIP] mcp_config.json already exists (use -ForceConfig to overwrite)"
}

$PluginConfigs = @(
  @{ Src = "config\plugin_data\agy-claude-studio\config.json"; Dst = "plugin_data\agy-claude-studio\config.json" },
  @{ Src = "config\sidecar_data\usage-monitor\panel\data\settings.json"; Dst = "sidecar_data\usage-monitor\panel\data\settings.json" }
)
Write-Host "`nSyncing plugin settings to $TargetAntigravityDir ..."
foreach ($item in $PluginConfigs) {
  $srcPath = Join-Path $RepoRoot $item.Src
  $dstPath = Join-Path $TargetAntigravityDir $item.Dst
  if (-not (Test-Path $srcPath)) { continue }
  if ($ForceConfig -or -not (Test-Path $dstPath)) {
    New-Item -ItemType Directory -Path (Split-Path $dstPath) -Force | Out-Null
    Copy-Item $srcPath $dstPath -Force
    Write-Host "  [OK] $($item.Dst)"
  } else {
    Write-Host "  [SKIP] $($item.Dst) already exists (use -ForceConfig to overwrite)"
  }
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
