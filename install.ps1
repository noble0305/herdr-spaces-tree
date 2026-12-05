param(
  [string]$RepoUrl = "https://github.com/noble0305/herdr-spaces-tree.git"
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
  $TargetMenu = Join-Path $ModsDir "my-menu"
  $TargetFiles = Join-Path $ModsDir "files-plus"
  $TargetQuota = Join-Path $ModsDir "quota-bar"
  $TargetTabs = Join-Path $ModsDir "sheet-tabs-tree"
  $TargetNewMenu = Join-Path $ModsDir "new-menu-plus"
  $TargetChanges = Join-Path $ModsDir "changes-plus"
  $TargetPane = Join-Path $ModsDir "sheet-pane-plus"
  $TargetModel = Join-Path $ModsDir "model-switcher"

  New-Item -ItemType Directory -Force -Path $LayoutsDir, $ModsDir | Out-Null
  Copy-Item -Force (Join-Path $SourceRoot "layouts\spaces-tree.json") $TargetLayout

  if (Test-Path $TargetMod) {
    Remove-Item -Recurse -Force $TargetMod
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\sheet-side-tree") $TargetMod

  if (Test-Path $TargetMenu) {
    Remove-Item -Recurse -Force $TargetMenu
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\my-menu") $TargetMenu

  if (Test-Path $TargetFiles) {
    Remove-Item -Recurse -Force $TargetFiles
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\files-plus") $TargetFiles

  if (Test-Path $TargetQuota) {
    Remove-Item -Recurse -Force $TargetQuota
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\quota-bar") $TargetQuota

  if (Test-Path $TargetTabs) {
    Remove-Item -Recurse -Force $TargetTabs
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\sheet-tabs-tree") $TargetTabs

  if (Test-Path $TargetNewMenu) {
    Remove-Item -Recurse -Force $TargetNewMenu
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\new-menu-plus") $TargetNewMenu

  if (Test-Path $TargetChanges) {
    Remove-Item -Recurse -Force $TargetChanges
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\changes-plus") $TargetChanges

  if (Test-Path $TargetPane) {
    Remove-Item -Recurse -Force $TargetPane
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\sheet-pane-plus") $TargetPane

  if (Test-Path $TargetModel) {
    Remove-Item -Recurse -Force $TargetModel
  }
  Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\model-switcher") $TargetModel

  Write-Host "Installed spaces-tree layout, sheet-side-tree, sheet-tabs-tree, sheet-pane-plus, model-switcher, new-menu-plus, my-menu, files-plus, changes-plus and quota-bar mods to $HerdrHome"

  if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
    herdr-app check $TargetMod
    herdr-app check $TargetMenu
    herdr-app check $TargetFiles
    herdr-app check $TargetQuota
    herdr-app check $TargetTabs
    herdr-app check $TargetNewMenu
    herdr-app check $TargetChanges
    herdr-app check $TargetPane
    herdr-app check $TargetModel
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
