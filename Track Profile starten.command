#!/bin/zsh
# Startet Track Profile lokal (macOS): Doppelklick genügt.
# Das Terminal-Fenster offen lassen, solange das Tool benutzt wird. Beenden mit Ctrl+C oder Fenster schließen.
cd "$(dirname "$0")" || exit 1
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"

if ! command -v npm >/dev/null 2>&1; then
  echo "Node.js ist nicht installiert. Bitte von https://nodejs.org installieren (Version 22.12 oder neuer)."
  read -k1 "?Taste drücken zum Schließen…"
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Erster Start: Abhängigkeiten werden installiert…"
  npm install || { read -k1 "?Installation fehlgeschlagen. Taste drücken zum Schließen…"; exit 1; }
fi

# Läuft das Tool schon (z. B. in einem anderen Fenster)? Dann nur den Browser öffnen.
if curl -s -o /dev/null --max-time 2 http://127.0.0.1:5173/; then
  echo "Track Profile läuft bereits – Browser wird geöffnet."
  open http://127.0.0.1:5173/
  exit 0
fi

echo "Track Profile startet – der Browser öffnet sich gleich."
npm run dev -- --open
