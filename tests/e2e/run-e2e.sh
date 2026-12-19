#!/bin/bash
# Full end-to-end tests (Linux/macOS). Needs: node deps (npm ci in node-server), pip install playwright fastapi
# python-multipart pillow uvicorn, and `python -m playwright install chromium`. Uses port 3995 (Node) and 8001 (AI stub).
set -e; HERE=$(cd "$(dirname "$0")" && pwd); ROOT="$HERE/../.."
cd "$ROOT/node-server"; PORT=3995 node server.js > "$HERE/node.log" 2>&1 & NODE=$!
python3 "$HERE/ai_stub.py" > "$HERE/ai.log" 2>&1 & AI=$!
trap "kill $NODE $AI 2>/dev/null" EXIT
for i in $(seq 1 50); do curl -s -o /dev/null http://127.0.0.1:3995/api/health && curl -s -o /dev/null http://127.0.0.1:8001/health && break; sleep 0.2; done
cd "$HERE"; python3 api_test.py; python3 xss.py; python3 full_e2e.py "$ROOT"
