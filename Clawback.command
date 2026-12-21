#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0])<24?1:0)' 2>/dev/null; then
  echo "Clawback needs Node.js 24 or newer. Install the LTS release from https://nodejs.org and reopen this file."
  read -r "?Press Return to close."
  exit 1
fi
exec node server.js --open
