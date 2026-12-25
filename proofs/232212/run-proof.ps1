# Native Windows PowerShell proof for openclaw/openclaw PR #232212 (issue #232211).
#
# The ClawHub package-miss exit now prints a fixed, shell-independent recovery command
# (`openclaw plugins search --help`) instead of splicing the request-derived package name
# into shell syntax. This run exercises that exit on a native Windows host through the
# shipped CLI entry point, and then runs the exact printed command in PowerShell.
#
# Cells:
#   A  package-miss exit names the failed package and prints the fixed help command (rc=1)
#   B  the printed command runs in PowerShell to rc=0 and shows plugins-search usage
#   C  an apostrophe in the failed name never reaches the printed command
#   D  ambient OPENCLAW_PROFILE scope is carried into the printed command
#   E  the version-stage 404 message is unchanged

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$repo = $env:PROOF_REPO
$outDir = Join-Path $PSScriptRoot "out"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$transcript = Join-Path $outDir "transcript.txt"

function Log([string]$msg) {
  Write-Host $msg
  Add-Content -Path $transcript -Value $msg -Encoding utf8
}

function Save-Output([string]$name, [string]$text) {
  Set-Content -Path (Join-Path $outDir $name) -Value $text -Encoding utf8
}

$verdicts = [ordered]@{}
function Cell([string]$name, [bool]$ok, [string]$detail) {
  $verdicts[$name] = $ok
  Log ("[cell] {0}: {1} - {2}" -f $name, $(if ($ok) { "PASS" } else { "FAIL" }), $detail)
}

$node = (Get-Command node).Source
$entry = Join-Path $repo "openclaw.mjs"
Log "node = $node"
Log "entry = $entry"
Log ("version = " + (& $node $entry --version 2>&1 | Select-Object -First 1))

# Isolated, credential-free state for every arm.
function New-ArmState([string]$label) {
  $root = Join-Path $env:TEMP ("proof-232212-" + $label)
  if (Test-Path $root) { Remove-Item -Recurse -Force $root }
  $homeDir = Join-Path $root "home"
  $state = Join-Path $root "state"
  New-Item -ItemType Directory -Force -Path $homeDir, $state | Out-Null
  return @{ Home = $homeDir; State = $state }
}

function Invoke-Cli {
  param(
    [hashtable]$Arm,
    [string[]]$Arguments,
    [hashtable]$ExtraEnv = @{}
  )
  $saved = @{}
  foreach ($k in $ExtraEnv.Keys) {
    $saved[$k] = [Environment]::GetEnvironmentVariable($k, "Process")
    [Environment]::SetEnvironmentVariable($k, $ExtraEnv[$k], "Process")
  }
  $savedHome = $env:USERPROFILE
  $savedState = $env:OPENCLAW_STATE_DIR
  $savedProfile = $env:OPENCLAW_PROFILE
  $env:USERPROFILE = $Arm.Home
  $env:HOME = $Arm.Home
  $env:OPENCLAW_STATE_DIR = $Arm.State
  $env:TERM = "dumb"
  try {
    $output = & $node $entry @Arguments 2>&1 | Out-String
    $code = $LASTEXITCODE
  } finally {
    $env:USERPROFILE = $savedHome
    $env:HOME = $savedHome
    $env:OPENCLAW_STATE_DIR = $savedState
    $env:OPENCLAW_PROFILE = $savedProfile
    foreach ($k in $ExtraEnv.Keys) {
      [Environment]::SetEnvironmentVariable($k, $saved[$k], "Process")
    }
  }
  return @{ Output = $output; Code = $code }
}

# --- Cell A: package miss, plain name -----------------------------------------
$armA = New-ArmState "a"
$a = Invoke-Cli -Arm $armA -Arguments @("plugins", "install", "clawhub:nonexistent-zzz-9999")
Save-Output "a-output.txt" $a.Output
Log "--- A output (rc=$($a.Code)) ---"
Log ($a.Output.Trim())
$cellA = ($a.Code -eq 1) `
  -and ($a.Output -match [regex]::Escape("Package not found on ClawHub: nonexistent-zzz-9999")) `
  -and ($a.Output -match [regex]::Escape('`openclaw plugins search --help`'))
Cell "A-package-miss-names-fixed-help" $cellA "rc=$($a.Code)"

# --- Cell B: run the printed command in PowerShell ----------------------------
$armB = New-ArmState "b"
$b = Invoke-Cli -Arm $armB -Arguments @("plugins", "search", "--help")
Save-Output "b-output.txt" $b.Output
Log "--- B output (rc=$($b.Code)) ---"
Log ($b.Output.Trim())
$cellB = ($b.Code -eq 0) -and ($b.Output -match "Usage: openclaw plugins search")
Cell "B-printed-command-runs" $cellB "rc=$($b.Code)"

# --- Cell C: apostrophe in the name stays out of the printed command ----------
$armC = New-ArmState "c"
$c = Invoke-Cli -Arm $armC -Arguments @("plugins", "install", "clawhub:o'brien-demo")
Save-Output "c-output.txt" $c.Output
Log "--- C output (rc=$($c.Code)) ---"
Log ($c.Output.Trim())
$printedCommand = ""
if ($c.Output -match 'Run `([^`]+)`') { $printedCommand = $Matches[1] }
Log "C printed command = $printedCommand"
$cellC = ($c.Code -eq 1) `
  -and ($c.Output -match [regex]::Escape("o'brien-demo")) `
  -and ($printedCommand -eq "openclaw plugins search --help") `
  -and (-not $printedCommand.Contains("'")) `
  -and (-not $printedCommand.Contains("o'brien"))
Cell "C-apostrophe-not-in-command" $cellC "printed=[$printedCommand]"

# --- Cell D: ambient profile scope carried into the printed command -----------
$armD = New-ArmState "d"
$d = Invoke-Cli -Arm $armD -Arguments @("plugins", "install", "clawhub:nosuch-zzz-999") -ExtraEnv @{ OPENCLAW_PROFILE = "team" }
Save-Output "d-output.txt" $d.Output
Log "--- D output (rc=$($d.Code)) ---"
Log ($d.Output.Trim())
$profileCommand = ""
if ($d.Output -match 'Run `([^`]+)`') { $profileCommand = $Matches[1] }
$cellD = ($d.Code -eq 1) -and ($profileCommand -eq "openclaw --profile team plugins search --help")
Cell "D-profile-scope-preserved" $cellD "printed=[$profileCommand]"

# --- Cell E: version-stage 404 unchanged -------------------------------------
$armE = New-ArmState "e"
$e = Invoke-Cli -Arm $armE -Arguments @("plugins", "install", "clawhub:codex@0.0.1")
Save-Output "e-output.txt" $e.Output
Log "--- E output (rc=$($e.Code)) ---"
Log ($e.Output.Trim())
$cellE = ($e.Code -eq 1) -and ($e.Output -match [regex]::Escape("Version not found on ClawHub:"))
Cell "E-version-stage-unchanged" $cellE "rc=$($e.Code)"

# --- Verdict -----------------------------------------------------------------
$allPass = -not ($verdicts.Values -contains $false)
Log ""
Log "=== VERDICT ==="
foreach ($k in $verdicts.Keys) {
  Log ("{0}: {1}" -f $k, $(if ($verdicts[$k]) { "PASS" } else { "FAIL" }))
}
Log ($(if ($allPass) { "OVERALL: PASS" } else { "OVERALL: FAIL" }))
Set-Content -Path (Join-Path $outDir "verdict.txt") -Value (@($verdicts.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) + @("OVERALL=$allPass")) -Encoding utf8

if (-not $allPass) { exit 1 }
