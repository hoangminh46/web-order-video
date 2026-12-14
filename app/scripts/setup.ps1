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

function Get-EnvValue([string]$file, [string]$key) {
  if (-not (Test-Path $file)) { return '' }
  $m = (Select-String -Path $file -Pattern "^$key=(.*)$").Matches | Select-Object -First 1
  if ($m) { return $m.Groups[1].Value.Trim() }
  return ''
}

function Write-CheckLine([string]$tag, [string]$color, [string]$text) {
  Write-Host ("  [{0}] " -f $tag) -ForegroundColor $color -NoNewline
  Write-Host $text
}

try {
  Update-SessionPath

  Write-Host '================================================================' -ForegroundColor Cyan
  Write-Host '  CAI DAT WEB ORDER VIDEO (WINDOWS)' -ForegroundColor Cyan
  Write-Host '  An toan khi chay lai - phan nao co roi se tu dong bo qua.' -ForegroundColor DarkGray
  Write-Host '================================================================' -ForegroundColor Cyan

  Write-Host "`n[1/6] Node.js >= 24" -ForegroundColor Yellow
  if (-not (Test-NodeOk)) { Install-WingetPackage 'OpenJS.NodeJS.LTS' 'Node.js' }
  if (-not (Test-NodeOk)) { throw 'Chua co Node.js >= 24. Cai tu https://nodejs.org roi chay lai Cai-dat.bat.' }

  Write-Host '[2/6] Git (Claude Code tren Windows can Git Bash)' -ForegroundColor Yellow
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Install-WingetPackage 'Git.Git' 'Git' }

  Write-Host '[3/6] Python 3.10-3.13' -ForegroundColor Yellow
  if (-not (Test-PythonOk)) { Install-WingetPackage 'Python.Python.3.12' 'Python 3.12' }
  if (-not (Test-PythonOk)) { throw 'Chua co Python 3.10-3.13. Cai tu https://python.org (tick "Add to PATH") roi chay lai Cai-dat.bat.' }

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

  Write-Host '[6/6] Thu vien cua app (Node + Python, Whisper + Bo render video)' -ForegroundColor Yellow
  Push-Location $AppDir
  try {
    $env:SKIP_PYTHON_SETUP = '1'
    & npm install --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw 'npm install that bai (kiem tra mang roi chay lai).' }
    Remove-Item Env:SKIP_PYTHON_SETUP -ErrorAction SilentlyContinue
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
    # Optional HyperFrames Chromium for AI motion graphics clips.
    $hfBin = Join-Path $AppDir 'node_modules\hyperframes\bin\hyperframes.mjs'
    if (Test-Path $hfBin) {
      & node $hfBin browser ensure
      if ($LASTEXITCODE -ne 0) { Write-Warning 'Chua tai duoc Chromium cho HyperFrames (se tu tai o lan tao hoat hoa dau tien).' }
    }
  } finally { Pop-Location }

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

  # Verify every component so the user sees a clear readiness checklist.
  $envFile = Join-Path $AppDir '.env'
  $password = Get-EnvValue $envFile 'APP_PASSWORD'
  $port = Get-EnvValue $envFile 'PORT'
  if (-not $port) { $port = '3210' }
  $runner = (Get-EnvValue $envFile 'RUNNER').ToLowerInvariant()

  $nodeOk = Test-NodeOk
  $nodeVer = if ($nodeOk) { (& node -v) } else { '' }
  $venvPy = Join-Path $AppDir '.venv\Scripts\python.exe'
  $pyWhisperOk = (Test-Path $venvPy) -and (Test-Native $venvPy @('-c', 'import PIL, faster_whisper'))
  $ffmpegOk = [bool](Get-Command ffprobe -ErrorAction SilentlyContinue)
  $rendererOk = Test-Path (Join-Path $AppDir 'renderer\node_modules\@remotion\renderer')
  $claudeOk = [bool](Get-Command claude -ErrorAction SilentlyContinue)
  $aiOk = $claudeOk -or ($runner -eq 'gemini')
  $capcutOk = Test-Path "$env:LOCALAPPDATA\CapCut\User Data\Projects\com.lveditor.draft"
  $serverOk = [bool](netstat -ano | Select-String "127\.0\.0\.1:$port\s+.*LISTENING")

  Write-Host ''
  Write-Host '================ KIEM TRA TRANG THAI HE THONG ================' -ForegroundColor Cyan
  if ($nodeOk) { Write-CheckLine 'OK' 'Green' "Node.js ($nodeVer)" } else { Write-CheckLine 'LOI' 'Red' 'Node.js >= 24 chua co' }
  if ($pyWhisperOk) { Write-CheckLine 'OK' 'Green' 'Python (.venv) + Pillow + Whisper' } else { Write-CheckLine 'LOI' 'Red' 'Thieu thu vien Python/Whisper trong app\.venv' }
  if ($ffmpegOk) { Write-CheckLine 'OK' 'Green' 'ffmpeg / ffprobe' } else { Write-CheckLine 'LOI' 'Red' 'Chua co ffmpeg/ffprobe' }
  if ($rendererOk) { Write-CheckLine 'OK' 'Green' 'Bo render video (Remotion + Chromium)' } else { Write-CheckLine 'LOI' 'Red' 'Chua cai du bo render trong app\renderer' }
  if ($serverOk) { Write-CheckLine 'OK' 'Green' "Server web dang chay tai http://127.0.0.1:$port" } else { Write-CheckLine 'LOI' 'Red' 'Server chua len (xem loi trong app\data\server.log)' }
  if ($claudeOk) { Write-CheckLine 'OK' 'Green' 'Claude Code (chi can dang nhap 1 lan neu chua dang nhap)' }
  elseif ($runner -eq 'gemini') { Write-CheckLine 'OK' 'Green' 'AI Runner: Gemini (RUNNER=gemini)' }
  else { Write-CheckLine 'CHUA CO' 'Yellow' 'Claude Code chua cai duoc (order AI chua chay duoc cho toi khi cai)' }
  if ($capcutOk) { Write-CheckLine 'OK' 'Green' 'CapCut PC (ho tro xuat project CapCut)' }
  else { Write-CheckLine 'TUY CHON' 'DarkGray' 'Chua thay CapCut PC (van dung web & xuat MP4 binh thuong; muon xuat CapCut thi cai va mo CapCut 1 lan)' }

  $allReady = $nodeOk -and $pyWhisperOk -and $ffmpegOk -and $rendererOk -and $serverOk -and $aiOk
  Write-Host ''
  if ($allReady) {
    Write-Host '================================================================' -ForegroundColor Green
    Write-Host '  HE THONG DA CAI DAT DAY DU VA SAN SANG SU DUNG!' -ForegroundColor Green
    Write-Host '================================================================' -ForegroundColor Green
  } else {
    Write-Host '================================================================' -ForegroundColor Yellow
    Write-Host '  CHUA SAN SANG HOAN TOAN - XEM MUC [LOI] / [CHUA CO] O TREN' -ForegroundColor Yellow
    Write-Host '  Hay kiem tra mang roi nhap dup lai Cai-dat.bat.' -ForegroundColor Yellow
    Write-Host '================================================================' -ForegroundColor Yellow
  }
  Write-Host "Web:       http://127.0.0.1:$port"
  Write-Host 'Tai khoan: admin'
  Write-Host "Mat khau:  $password   (luu trong app\.env)"
  Write-Host 'Hang ngay: nhap dup Bat-server.bat de bat, Tat-server.bat de tat.'

  if ($claudeOk -and $runner -ne 'gemini' -and [Environment]::UserInteractive) {
    Write-Host ''
    $ans = Read-Host 'Neu chua dang nhap Claude, go Y roi nhan Enter de mo dang nhap ngay (Enter de bo qua)'
    if ($ans -match '^[yY]') {
      & claude
    }
  }
} catch {
  Write-Host ''
  Write-Host '================================================================' -ForegroundColor Red
  Write-Host "  LOI CAI DAT: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host '  Hay kiem tra mang/quyen roi nhap dup lai Cai-dat.bat' -ForegroundColor Yellow
  Write-Host '  (cac phan da cai thanh cong se tu dong duoc bo qua).' -ForegroundColor Yellow
  Write-Host '================================================================' -ForegroundColor Red
  exit 1
}
