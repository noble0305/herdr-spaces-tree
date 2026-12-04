param(
  [string]$RepoUrl = "https://github.com/YOUR_USERNAME/herdr-spaces-tree.git"
)

$ErrorActionPreference = "Stop"

$HerdrHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $env:USERPROFILE ".config\herdr-app" }
$SourceRoot = $PSScriptRoot
$TempDir = $null

try {
  if (-not $SourceRoot -or -not (Test-Path (Join-Path $SourceRoot "layouts\spaces-tree.json"))) {
    $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("herdr-spaces-tree-" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
    Write-Host "Cloning $RepoUrl..."
    git clone --depth 1 $RepoUrl $TempDir
    if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
    $SourceRoot = $TempDir
  }

  $LayoutsDir = Join-Path $HerdrHome "layouts"
  $ModsDir = Join-Path $HerdrHome "mods"
  $TargetLayout = Join-Path $LayoutsDir "spaces-tree.json"
  $TargetMod = Join-Path $ModsDir "sheet-side-tree"

  New-Item -ItemType Directory -Force -Path $LayoutsDir, $ModsDir | Out-Null
  Copy-Item -Force (Join-Path $SourceRoot "layouts\spaces-tree.json") $TargetLayout

  if (Test-Path $TargetMod) {
    Remove-Item -Recurse -Force $TargetMod
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\sheet-side-tree") $TargetMod

  Write-Host "Installed spaces-tree layout and sheet-side-tree mod to $HerdrHome"

  if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
    herdr-app check $TargetMod
    herdr-app do layout.switch --name spaces-tree
    Write-Host "Switched Herdr layout to 'spaces-tree'."
  } else {
    Write-Host "Note: 'herdr-app' not found in PATH. Switch layout manually in Herdr (Ctrl+Shift+L)."
  }
} finally {
  if ($TempDir -and (Test-Path $TempDir)) {
    Remove-Item -Recurse -Force $TempDir
  }
}
