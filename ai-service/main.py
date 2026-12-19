from fastapi import FastAPI, UploadFile, File, HTTPException
from ultralytics import YOLO
from PIL import Image, UnidentifiedImageError
import torch
import io
from pathlib import Path
import uvicorn

app = FastAPI(title="Object Geolocation AI")

# Keep this in sync with the Node.js API proxy configuration.
HOST = "127.0.0.1"
PORT = 8001
MAX_IMAGE_BYTES = 2_000_000
ALLOWED_CONTENT_TYPES = {"image/jpeg", "image/png", "image/webp"}

# Load the model once when this module starts, not once per request.
device = 0 if torch.cuda.is_available() else "cpu"
# FIX: resolve the weights next to this file. A bare "yolo11n.pt" depends on the current
# directory; starting uvicorn from another folder re-downloaded (or failed offline).
MODEL_PATH = Path(__file__).resolve().parent / "yolo11n.pt"
model = YOLO(str(MODEL_PATH))


@app.get("/health")
def health():
    cuda_available = torch.cuda.is_available()
    return {
        "status": "ok",
        "cuda": cuda_available,
        "device": torch.cuda.get_device_name(0) if cuda_available else "CPU",
        "model": MODEL_PATH.name,
    }


@app.post("/detect")
async def detect(file: UploadFile = File(...)):
    if file.content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(status_code=415, detail="Use JPEG, PNG or WebP")

    # Read at most one byte beyond the limit, so oversized uploads are not
    # fully loaded into memory before being rejected.
    data = await file.read(MAX_IMAGE_BYTES + 1)
    await file.close()
    if not data:
        raise HTTPException(status_code=400, detail="Uploaded image is empty")
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image too large (max 2 MB)")

    try:
        image = Image.open(io.BytesIO(data))
        image.verify()
        # verify() invalidates the image object; reopen it for conversion.
        image = Image.open(io.BytesIO(data)).convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid or corrupted image")

    try:
        result = model.predict(
            image,
            imgsz=640,
            conf=0.35,
            device=device,
            verbose=False,
        )[0]
    except Exception as exc:
        # Avoid returning internal exception details to API clients.
        raise HTTPException(status_code=500, detail="YOLO inference failed") from exc

    detections = []
    if result.boxes is not None:
        for box in result.boxes:
            detections.append({
                "label": model.names[int(box.cls.item())],
                "confidence": round(float(box.conf.item()), 3),
                "bbox": [round(float(v), 1) for v in box.xyxy[0].tolist()],
            })

    return {"detections": detections}


if __name__ == "__main__":
    # This entry point is what was missing: `python main.py` exited immediately.
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
