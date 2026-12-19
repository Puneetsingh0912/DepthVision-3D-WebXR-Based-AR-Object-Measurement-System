AI SERVICE (Python + YOLO)

Windows PowerShell:
  cd ai-service
  py -m venv .venv
  .\.venv\Scripts\Activate.ps1
  python -m pip install --upgrade pip
  pip install -r requirements.txt
  python -m uvicorn main:app --host 127.0.0.1 --port 8001

Health: http://127.0.0.1:8001/health
The first YOLO run may download the yolo11n.pt weights. GPU is used when PyTorch CUDA is available; otherwise it falls back to CPU.
