[CmdletBinding()]
param(
    [ValidateSet("ai", "lite")][string]$Variant = "ai",
    [ValidateSet("all", "smad", "none")][string]$Models,
    [ValidateSet("default", "cpu", "cu124", "cu121", "cu118")][string]$Torch = "default",
    [string]$HfEndpoint,
    [string]$FfmpegDir,
    [switch]$BundleFfmpeg,
    [switch]$NoBundleFfmpeg,
    [switch]$RefreshModels,
    [switch]$SkipSidecar,
    [switch]$SkipTauri,
    [switch]$Portable
)

$ErrorActionPreference = "Stop"
if ($BundleFfmpeg -and $NoBundleFfmpeg) {
    throw "-BundleFfmpeg 与 -NoBundleFfmpeg 只能选择一个。"
}
if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    throw "找不到 python，请安装 Python 3.11 或以上版本并加入 PATH。"
}

$arguments = @((Join-Path $PSScriptRoot "build_desktop.py"), "--variant", $Variant.ToLowerInvariant(), "--torch", $Torch.ToLowerInvariant())
if ($Models) { $arguments += @("--models", $Models.ToLowerInvariant()) }
if ($HfEndpoint) { $arguments += @("--hf-endpoint", $HfEndpoint) }
if ($FfmpegDir) { $arguments += @("--ffmpeg-dir", $FfmpegDir) }
if ($BundleFfmpeg) { $arguments += "--bundle-ffmpeg" }
if ($NoBundleFfmpeg) { $arguments += "--no-bundle-ffmpeg" }
if ($RefreshModels) { $arguments += "--refresh-models" }
if ($SkipSidecar) { $arguments += "--skip-sidecar" }
if ($SkipTauri) { $arguments += "--skip-tauri" }
if ($Portable) { $arguments += "--portable" }
& python @arguments
exit $LASTEXITCODE
