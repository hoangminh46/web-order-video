# One-time setup on a Windows machine: installs what is missing, the app's packages and autostart, then starts the server.
# Safe to run again; it skips what is already there. Messages stay unaccented because PowerShell 5.1 reads this file as ANSI.
$ErrorActionPreference = 'Stop'
$AppDir = Split-Path -Parent $PSScriptRoot
$RootDir = Split-Path -Parent $AppDir
$TaskName = 'Web Order Video'

function Update-SessionPath {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') + ";$env:USERPROFILE\.local\bin"
}

function Test-Native([string]$cmd, [string[]]$arguments) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { return $false }
  try { & $cmd @arguments *> $null; return $LASTEXITCODE -eq 0 } catch { return $false }
}

function Install-WingetPackage([string]$id, [string]$label) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw "May chua co winget (App Installer). Hay tu cai $label roi chay lai Cai-dat.bat."
  }
  Write-Host "==> Dang cai $label ..." -ForegroundColor Cyan
  # winget exits non-zero for "already installed"; the check after each install is what counts.
  & winget install --id $id -e --silent --accept-source-agreements --accept-package-agreements
  Update-SessionPath
}

function Test-NodeOk { Test-Native 'node' @('-e', 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)') }
$pyCheck = 'import sys; sys.exit(0 if (3, 10) <= sys.version_info < (3, 14) else 1)'
function Test-PythonOk { (Test-Native 'python' @('-c', $pyCheck)) -or (Test-Native 'py' @('-3.12', '-c', $pyCheck)) -or (Test-Native 'py' @('-3.11', '-c', $pyCheck)) -or (Test-Native 'py' @('-3.13', '-c', $pyCheck)) -or (Test-Native 'py' @('-3', '-c', $pyCheck)) }

Update-SessionPath

Write-Host '[1/6] Node.js >= 24' -ForegroundColor Yellow
if (-not (Test-NodeOk)) { Install-WingetPackage 'OpenJS.NodeJS.LTS' 'Node.js' }
if (-not (Test-NodeOk)) { throw 'Chua co Node.js >= 24. Cai tu https://nodejs.org roi chay lai Cai-dat.bat.' }

Write-Host '[2/6] Git (Claude Code tren Windows can Git Bash)' -ForegroundColor Yellow
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Install-WingetPackage 'Git.Git' 'Git' }

Write-Host '[3/6] Python >= 3.10' -ForegroundColor Yellow
if (-not (Test-PythonOk)) { Install-WingetPackage 'Python.Python.3.12' 'Python 3.12' }
if (-not (Test-PythonOk)) { throw 'Chua co Python >= 3.10. Cai tu https://python.org (tick "Add to PATH") roi chay lai Cai-dat.bat.' }

Write-Host '[4/6] ffmpeg' -ForegroundColor Yellow
if (-not (Get-Command ffprobe -ErrorAction SilentlyContinue)) { Install-WingetPackage 'Gyan.FFmpeg' 'ffmpeg' }
if (-not (Get-Command ffprobe -ErrorAction SilentlyContinue)) { throw 'Chua co ffmpeg/ffprobe trong PATH. Cai tu https://www.gyan.dev/ffmpeg/builds roi chay lai.' }

Write-Host '[5/6] Claude Code' -ForegroundColor Yellow
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
  Write-Host '==> Dang cai Claude Code ...' -ForegroundColor Cyan
  try { Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression } catch { Write-Warning "Khong cai duoc Claude Code: $_" }
  Update-SessionPath
}
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
  Write-Warning 'Chua co lenh claude. Xem https://docs.claude.com/claude-code de cai, hoac dat RUNNER=gemini trong app\.env.'
}

Write-Host '[6/6] Thu vien cua app (Node + Python, Whisper)' -ForegroundColor Yellow
Push-Location $AppDir
try {
  $env:SKIP_PYTHON_SETUP = '1'
  & npm install --no-fund --no-audit
  if ($LASTEXITCODE -ne 0) { throw 'npm install that bai (kiem tra mang roi chay lai).' }
  Remove-Item Env:SKIP_PYTHON_SETUP
  & node scripts/setup-python.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Cai thu vien Python that bai (kiem tra mang roi chay lai).' }
  # Video renderer (Remotion) and the headless Chromium it draws frames with.
  Push-Location renderer
  try {
    & npm ci --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw 'Cai bo render video that bai (kiem tra mang roi chay lai).' }
    & npx remotion browser ensure
    if ($LASTEXITCODE -ne 0) { throw 'Tai Chromium cho bo render that bai (kiem tra mang roi chay lai).' }
  } finally { Pop-Location }
} finally { Pop-Location }

if (-not (Test-Path "$env:LOCALAPPDATA\CapCut\User Data\Projects\com.lveditor.draft")) {
  Write-Host 'Khong thay CapCut (khong bat buoc): web van lam, sua va xuat MP4 day du. Muon xuat them project CapCut thi cai CapCut PC (https://www.capcut.com), mo no 1 lan roi tat/bat lai server.'
}

try {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AppDir\scripts\start-server.ps1`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Write-Host "Da dang ky tu bat server khi dang nhap Windows (task '$TaskName')." -ForegroundColor Green
} catch {
  Write-Warning "Khong dang ky duoc tu bat cung Windows ($_). Van dung Bat-server.bat binh thuong."
}

& cmd.exe /c "`"$RootDir\Bat-server.bat`""

$envFile = Join-Path $AppDir '.env'
$password = if (Test-Path $envFile) { ((Select-String -Path $envFile -Pattern '^APP_PASSWORD=(.*)$').Matches | Select-Object -First 1).Groups[1].Value }
$port = if (Test-Path $envFile) { ((Select-String -Path $envFile -Pattern '^PORT=(\d+)').Matches | Select-Object -First 1).Groups[1].Value }
if (-not $port) { $port = '3210' }
Write-Host ''
Write-Host '==================== CAI DAT XONG ====================' -ForegroundColor Green
Write-Host "Web:       http://127.0.0.1:$port"
Write-Host 'Tai khoan: admin'
Write-Host "Mat khau:  $password   (luu trong app\.env)"
Write-Host 'Neu chua dang nhap Claude: mo terminal, go  claude  va dang nhap 1 lan.'
Write-Host 'Lan sau: Bat-server.bat de bat, Tat-server.bat de tat.'
