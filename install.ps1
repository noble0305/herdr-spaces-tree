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
  $ThemesDir = Join-Path $HerdrHome "themes"
  $TargetLayout = Join-Path $LayoutsDir "spaces-tree.json"
  $Mods = @(
    "sheet-side-tree",
    "my-menu",
    "files-plus",
    "quota-bar",
    "sheet-tabs-tree",
    "new-menu-plus",
    "changes-plus",
    "sheet-pane-plus",
    "model-switcher",
    "ops-panel",
    "ask-close-tab",
    "ask-close-pane",
    "ask-quit",
    "reopen-tab",
    "quick-terminal",
    "berth",
    "prompt-editor",
    "skillshare",
    "tools-menu",
    "herdsidian",
    "git-graph"
  )

  New-Item -ItemType Directory -Force -Path $LayoutsDir, $ModsDir, $ThemesDir | Out-Null
  Copy-Item -Force (Join-Path $SourceRoot "layouts\spaces-tree.json") $TargetLayout
  $SourceThemes = Join-Path $SourceRoot "themes"
  if (Test-Path $SourceThemes) {
    Copy-Item -Force (Join-Path $SourceThemes "*.json") $ThemesDir
  }

  foreach ($mod in $Mods) {
    $Target = Join-Path $ModsDir $mod
    if (Test-Path $Target) {
      Remove-Item -Recurse -Force $Target
    }
    Copy-Item -Recurse -Force (Join-Path $SourceRoot "mods\$mod") $Target
  }

  Write-Host "Installed spaces-tree layout and $($Mods.Count) mods to $HerdrHome"

  if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
    foreach ($mod in $Mods) {
      herdr-app check (Join-Path $ModsDir $mod)
    }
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
