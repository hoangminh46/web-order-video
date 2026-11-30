# Sourced by the macOS scripts: double-clicked .command files may not load the shell profile that puts Homebrew and Claude on PATH.
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if [ -x "$b" ]; then eval "$("$b" shellenv)"; break; fi
done
export PATH="$HOME/.local/bin:$PATH"
