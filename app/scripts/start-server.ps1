# Runs the web server in the background and brings it back if it stops. Started by the "Web Order Video" scheduled task.
Set-Location (Split-Path -Parent $PSScriptRoot)
New-Item -ItemType Directory -Force data | Out-Null

while ($true) {
  # cmd does the redirect because PowerShell 5.1 would rewrite the server's output as error records.
  & cmd.exe /c "node src\server.js >> data\server.log 2>&1"
  Start-Sleep -Seconds 10
}
