<#
.SYNOPSIS
  打包 Windows 免安装便携版压缩包，用于上传到 GitHub Releases。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/build-portable-zip.ps1
  powershell -ExecutionPolicy Bypass -File scripts/build-portable-zip.ps1 -BundleNode
#>
param(
  [switch]$BundleNode
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$releaseDir = Join-Path $root 'release'
$stageDir = Join-Path $releaseDir 'ai-video-workbench-win-portable'
$zipPath = Join-Path $releaseDir 'ai-video-workbench-win-portable.zip'

Push-Location $root
try {
  if (-not (Test-Path 'node_modules')) {
    Write-Host '[1/4] 安装依赖...'
    npm ci
  }
  Write-Host '[2/4] 构建前端产物...'
  npm run build

  Write-Host '[3/4] 组装便携版目录...'
  if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

  foreach ($item in @('dist', 'server', 'public', 'node_modules', 'package.json', '.env.example', '一键启动.bat', 'README.md', 'LICENSE')) {
    $srcPath = Join-Path $root $item
    if (Test-Path $srcPath) {
      Copy-Item $srcPath (Join-Path $stageDir $item) -Recurse -Force
    }
  }

  if ($BundleNode) {
    $nodeCmd = Get-Command node.exe -ErrorAction Stop
    $runtimeDir = Join-Path $stageDir 'runtime'
    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    Copy-Item $nodeCmd.Source (Join-Path $runtimeDir 'node.exe') -Force
    Write-Host "已内嵌便携版 node.exe: $($nodeCmd.Source)"
  }

  Write-Host '[4/4] 压缩生成 ZIP...'
  Compress-Archive -Path $stageDir -DestinationPath $zipPath -Force
  Remove-Item $stageDir -Recurse -Force
  Write-Host "打包完成：$zipPath"
} finally {
  Pop-Location
}
