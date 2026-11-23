# Stops the background server, including any Claude run it started. Stopping the task alone leaves node running.
Stop-ScheduledTask -TaskName "Web Order Video" -ErrorAction SilentlyContinue

$listener = Get-NetTCPConnection -LocalPort 3210 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  & taskkill.exe /PID $listener.OwningProcess /T /F | Out-Null
}
