#!/usr/bin/env bash
# Starts the API (port 4000) and the web app (port 3000). Runs each time you open the codespace.
cd "$(dirname "$0")/.."

if node -e "require('net').connect(3000,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" 2>/dev/null; then
  echo "The app is already running. Open the Ports tab and click the globe next to port 3000."
  exit 0
fi

if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo "No GEMINI_API_KEY secret found: AI drafting, voice dictation and the bot are off. Everything else works."
fi
echo "Starting the clinic app. When you see 'Ready', open the Ports tab and click the globe next to port 3000."
echo "Demo login: 9000000002 (doctor) or 9000000003 (receptionist). The OTP is shown on screen."

(cd apps/api && pnpm dev) &
(cd apps/web && pnpm start) &
wait
