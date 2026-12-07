# Sourced by the macOS scripts: double-clicked .command files may not load the shell profile that puts Homebrew, Node and Claude on PATH.
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if [ -x "$b" ]; then eval "$("$b" shellenv)"; break; fi
done
export PATH="$HOME/.local/bin:$HOME/.volta/bin:$HOME/.fnm/aliases/default/bin:$PATH"
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' >/dev/null 2>&1; then
  for d in "$HOME"/.nvm/versions/node/v2[4-9].*/bin "$HOME"/.nvm/versions/node/v[3-9][0-9].*/bin; do
    [ -d "$d" ] && export PATH="$d:$PATH"
  done
fi
