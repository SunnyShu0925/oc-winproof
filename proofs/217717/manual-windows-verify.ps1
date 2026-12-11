# Windows Git-Install 手动验证脚本 (PR #217760)
# ===============================================
# 目的：从 latest stable v2026.12.8 出发 → 升级到 PR head → 再由安装后的新版本 updater 执行一次后续升级
#       验证修复后的 junction 不会在 publish rename 后悬空。
# 请在 Windows PowerShell 里逐段执行，每段输出存档。

# ====== 0. 环境变量（根据你的实际情况调整）======
$StateDir = "$env:USERPROFILE\.openclaw"        # OPENCLAW_STATE_DIR
$GitDir   = "$env:USERPROFILE\openclaw"         # OPENCLAW_GIT_DIR（git checkout 位置）
$OpenClaw  = "openclaw"                          # 如果不在 PATH 里，改成完整路径如 $GitDir\node_modules\.bin\openclaw.cmd
$RepoBase = "https://github.com/SunnyShu0925/openclaw.git"

Write-Host "StateDir: $StateDir"
Write-Host "GitDir:   $GitDir"
Write-Host "openclaw: $OpenClaw"

# ====== 1. 记录基线：当前 serving 版本、slot、junction 目标 ======
Write-Host "=== STEP 1: BASELINE ==="
cd $GitDir
git log -1 --format='BASELINE HEAD=%H %s'

$slot = Join-Path $StateDir "git-install\openclaw"
if (Test-Path $slot) {
    Get-Item $slot -Force | Select-Object FullName, LinkType, Target
    Get-Item (Get-Item $slot -Force).Target | Select-Object FullName
}

# 找 memory-lancedb 的 dist junction
$lancedbLink = Get-ChildItem "$StateDir\git-install" -Recurse -Filter "lancedb" -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match "memory-lancedb" -and $_.Attributes -match "ReparsePoint" } |
    Select-Object -First 1
if ($lancedbLink) {
    Write-Host "dist lancedb junction:"
    $lancedbLink | Select-Object FullName, LinkType, Target
}

# ====== 2. Hop 1: 安装 PR head，用 OPENCLAW_UPDATE_DEV_TARGET_REF 定向 ======
# 注意：如果你有 Gateway service，先 stop 它（openclaw gateway stop）。
# --no-restart 跳过自动重启，方便我们检查 trial 状态。
Write-Host "=== STEP 2: HOP 1 — upgrade v2026.12.8 → PR head ==="
cd $GitDir
git fetch --tags origin
git checkout v2026.12.8
# 确保 HEAD 是基线
git log -1 --oneline

# 设置目标为 PR head（commit c24813ba68c）
$env:OPENCLAW_UPDATE_DEV_TARGET_REF = "c24813ba68c0508631311bbb44c1051c1721a38c"
& $OpenClaw update --channel dev --no-restart 2>&1 | Tee-Object "$StateDir\hop1-update.log"

Write-Host "--- hop1 trial state ---"
if (Test-Path "$StateDir\git-install\releases\.trial") {
    Get-Content "$StateDir\git-install\releases\.trial"
}
Write-Host "--- hop1 slot ---"
Get-Item "$StateDir\git-install\openclaw" -Force | Select-Object FullName, LinkType, Target

# ====== 3. 激活 hop1（启动 Gateway 让它 settle trial）======
# 如果之前停了 Gateway，现在 start。等它 ready 后 trial 应该消失。
Write-Host "=== STEP 3: ACTIVATE HOP 1 ==="
& $OpenClaw gateway start 2>&1 | Tee-Object "$StateDir\hop1-gateway.log"
Start-Sleep -Seconds 30  # 等 Gateway settle trial

Write-Host "--- hop1 trial after settle ---"
if (Test-Path "$StateDir\git-install\releases\.trial") {
    Get-Content "$StateDir\git-install\releases\.trial"
    Write-Host "(trial still present — 可能没有 Gateway 成功启动)"
} else {
    Write-Host "(trial cleared — Gateway ready 成功)"
}

# ====== 4. 检查 hop1 修复后的 junction 状态 ======
Write-Host "=== STEP 4: HOP 1 JUNCTION CHECK ==="
$slot = Join-Path $StateDir "git-install\openclaw"
$releaseRoot = (Get-Item $slot -Force).Target
Write-Host "serving release: $releaseRoot"

$distLink     = Join-Path $releaseRoot "dist\extensions\memory-lancedb\node_modules\@lancedb\lancedb"
$storePkg     = Join-Path $releaseRoot "node_modules\.pnpm"
Write-Host "dist junction readlink:"
Get-Item $distLink -Force | Select-Object FullName, LinkType, Target
Write-Host "dist junction contains '.staging-'?" ((Get-Item $distLink -Force).Target -match "\.staging-")

# 在 .pnpm 里找 native junction
$nativeLink = Get-ChildItem $storePkg -Recurse -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq "native" -and $_.Attributes -match "ReparsePoint" } |
    Select-Object -First 1
if ($nativeLink) {
    Write-Host "transitive native junction readlink:"
    $nativeLink | Select-Object FullName, LinkType, Target
    Write-Host "native junction contains '.staging-'?" ($nativeLink.Target -match "\.staging-")
} else {
    Write-Host "No native junction found in .pnpm (openclaw v2026.12.8 可能没有 LanceDB native 依赖)"
}

# ====== 5. 检查 native binding 能否加载 ======
# 真实 native binding 在实际 dist 里；harness 里写的是 synthetic。
# 这里只要 junction 不指向已消失的 .staging- 就算 PASS。
Write-Host "=== STEP 5: NATIVE BINDING CHECK ==="
Write-Host "如果上面两个 junction 的 Target 都不含 '.staging-'，则 PASS。"
Write-Host "如果含 '.staging-' 但目标目录还在（第一次 hop 可能残留 staging），也算正常。"

# ====== 6. Hop 2: 从 hop1 serving release 执行第二次 update ======
# 这是 Rev3 要的"由新版本 updater 执行后续升级"。
# 新 target 用 proof/217717-hop2 分支（= PR head + no-op，确保会产生新 release）
Write-Host "=== STEP 6: HOP 2 — hop1 serving release → proof/217717-hop2 ==="
$env:OPENCLAW_UPDATE_DEV_TARGET_REF = "8415a496e44"  # proof/217717-hop2 branch head
& $OpenClaw update --channel dev --no-restart 2>&1 | Tee-Object "$StateDir\hop2-update.log"

Write-Host "--- hop2 trial ---"
if (Test-Path "$StateDir\git-install\releases\.trial") {
    Get-Content "$StateDir\git-install\releases\.trial"
}

# ====== 7. 激活 hop2 ======
& $OpenClaw gateway start 2>&1 | Tee-Object "$StateDir\hop2-gateway.log"
Start-Sleep -Seconds 30

# ====== 8. 最终 junction 检查（hop2 serving release）======
Write-Host "=== STEP 8: FINAL JUNCTION CHECK (hop2 serving) ==="
$slot = Join-Path $StateDir "git-install\openclaw"
$releaseRoot = (Get-Item $slot -Force).Target
Write-Host "serving release: $releaseRoot"
Write-Host "release path contains '.staging-'?" ($releaseRoot -match "\.staging-")

$distLink = Join-Path $releaseRoot "dist\extensions\memory-lancedb\node_modules\@lancedb\lancedb"
Get-Item $distLink -Force | Select-Object FullName, LinkType, Target
Write-Host "dist junction contains '.staging-'?" ((Get-Item $distLink -Force).Target -match "\.staging-")

# ====== 9. memory_recall ======
# 需要 Gateway 运行 + LanceDB plugin 可用。
Write-Host "=== STEP 9: MEMORY RECALL ==="
try {
    & $OpenClaw ltm search "test" 2>&1 | Tee-Object "$StateDir\memory-search.log"
    Write-Host "ltm search exit=$LASTEXITCODE"
} catch {
    Write-Host "ltm search threw: $_"
}

try {
    & $OpenClaw ltm stats 2>&1 | Tee-Object "$StateDir\memory-stats.log"
} catch {
    Write-Host "ltm stats threw: $_"
}

# ====== 10. 归档 ======
Write-Host "=== STEP 10: COLLECT LOGS ==="
$out = "$env:USERPROFILE\proof-217760-artifacts-$(Get-Date -Format 'yyyyMMdd-HHmm')"
New-Item -ItemType Directory -Force -Path $out | Out-Null
Copy-Item "$StateDir\hop1-*.log", "$StateDir\hop2-*.log", "$StateDir\memory-*.log" $out -ErrorAction SilentlyContinue

# 关键 junction 状态快照
$slot = Join-Path $StateDir "git-install\openclaw"
$releaseRoot = (Get-Item $slot -Force).Target
"# Final state at $(Get-Date)" | Out-File "$out\summary.md" -Encoding utf8
"- Serving release: $releaseRoot" | Out-File "$out\summary.md" -Append -Encoding utf8
"- Slot linkType: $((Get-Item $slot -Force).LinkType)" | Out-File "$out\summary.md" -Append -Encoding utf8
"- Slot target: $((Get-Item $slot -Force).Target)" | Out-File "$out\summary.md" -Append -Encoding utf8
"- Slot target contains '.staging-': $((Get-Item $slot -Force).Target -match '\.staging-')" | Out-File "$out\summary.md" -Append -Encoding utf8

$distLink = Join-Path $releaseRoot "dist\extensions\memory-lancedb\node_modules\@lancedb\lancedb"
"- dist lancedb target: $((Get-Item $distLink -Force).Target)" | Out-File "$out\summary.md" -Append -Encoding utf8
"- dist junction contains '.staging-': $((Get-Item $distLink -Force).Target -match '\.staging-')" | Out-File "$out\summary.md" -Append -Encoding utf8

Write-Host "Artifacts collected at $out"
Write-Host "=== DONE. 把这个 $out 目录打包上传到 PR #217760，或者 @sunnyShu0925 ==="
