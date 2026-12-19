# DepthVision — run each block in a SEPARATE PowerShell window from this project folder.

# Terminal 1: Node server (first time: npm ci)
Set-Location "$PSScriptRoot\node-server"
if (-not (Test-Path node_modules)) { npm ci }
npm start

# Terminal 2 (run separately):
# Set-Location "$PSScriptRoot\ai-service"
# if (-not (Test-Path .venv)) { py -m venv .venv; .\.venv\Scripts\Activate.ps1; pip install -r requirements.txt }
# .\.venv\Scripts\Activate.ps1
# python -m uvicorn main:app --host 127.0.0.1 --port 8001

# Terminal 3 (run separately):
# cloudflared tunnel --url http://127.0.0.1:3000

# After a phone test (run separately):
# Set-Location "$PSScriptRoot\node-server"; npm run verify
