#!/usr/bin/env bash
# Runs inside the Sprite. Builds the uploaded release and (re)creates the service. The address stays private.
set -euo pipefail
cd /home/sprite/intro
npm ci --no-audit --no-fund --silent
npm run build --silent
OPENAI=$(sprite-env connectors find openai | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);if(r.match!=="connected")process.exit(1);console.log(r.connector.gateway_base_url.split("/").pop())})')
sprite-env services create http --restart always --port 8080 --protocol http --dir /home/sprite/intro \
  --env DATA_DIR=/home/sprite/intro-data --env KEEP_AWAKE=1 --env OPENAI_CONNECTION_ID="$OPENAI" \
  --env PUBLIC_URL="${1:?public address}" --env CLIENT_IP_HEADER=fly-client-ip -- node --no-warnings dist/server.js >/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf localhost:8080/health && break; sleep 0.5; done
echo
