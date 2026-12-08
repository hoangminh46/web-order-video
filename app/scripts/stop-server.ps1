# Stops the background server, including any Claude run it started. Stopping the task alone leaves node running.
Stop-ScheduledTask -TaskName "Web Order Video" -ErrorAction SilentlyContinue

# Bat-server.bat starts the restart loop directly when the task is missing; kill it so it does not bring node back.
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*start-server.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$Port = 3210
$envFile = Join-Path (Split-Path -Parent $PSScriptRoot) '.env'
if (Test-Path $envFile) {
  $m = Select-String -Path $envFile -Pattern '^PORT=(\d+)' | Select-Object -First 1
  if ($m) { $Port = [int]$m.Matches[0].Groups[1].Value }
}

$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  & taskkill.exe /PID $listener.OwningProcess /T /F | Out-Null
}
