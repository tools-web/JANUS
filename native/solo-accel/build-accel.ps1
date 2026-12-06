# 构建 Solo Desktop 原生 Rust 加速侧车（solo-accel.exe）
# 零外部 crate 依赖，使用 --remap-path-prefix 清除个人源码路径，输出到 vendor/accel/solo-accel.exe
$ErrorActionPreference = 'Stop'
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path $cargoBin) { $env:PATH = "$cargoBin;$env:PATH" }

$crateDir = $PSScriptRoot
$appRoot = Split-Path -Parent (Split-Path -Parent $crateDir)
$outDir = Join-Path $appRoot 'vendor\accel'
$targetDir = Join-Path $env:TEMP 'solo-accel-target'

$env:RUSTFLAGS = "--remap-path-prefix=$crateDir=/solo-accel --remap-path-prefix=$env:USERPROFILE=/user"
& cargo build --release --manifest-path (Join-Path $crateDir 'Cargo.toml') --target-dir $targetDir
if ($LASTEXITCODE -ne 0) { throw "cargo build 失败 ($LASTEXITCODE)" }

New-Item -ItemType Directory -Force $outDir | Out-Null
$exe = Join-Path $targetDir 'release\solo-accel.exe'
$dest = Join-Path $outDir 'solo-accel.exe'
Copy-Item -Force $exe $dest
$len = (Get-Item $dest).Length
$hash = (Get-FileHash $dest -Algorithm SHA256).Hash.ToLower()
Write-Host ("solo-accel 构建完成：{0} ({1} KB) SHA256={2}" -f $dest, [math]::Round($len / 1KB, 1), $hash)
