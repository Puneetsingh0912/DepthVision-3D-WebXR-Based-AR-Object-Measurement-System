(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const consent = $("gpuYoloConsent");
  const startBtn = $("gpuYoloStart");
  const stopBtn = $("gpuYoloStop");
  const status = $("gpuYoloStatus");
  const results = $("gpuYoloResults");

  let enabled = false;
  let busy = false;
  let timer = null;
  let canvas = null;
  let ctx = null;
  let lastDetection = null;
  let requestController = null;
  let runId = 0;

  const MAX_WIDTH = 640;
  const INTERVAL_MS = 900;
  const MIN_CONFIDENCE = 0.45;

  function setStatus(message) {
    if (status) status.textContent = message;
  }

  function stop() {
    enabled = false;
    runId++;
    if (timer) clearInterval(timer);
    timer = null;
    if (requestController) requestController.abort();
    requestController = null;
    if (stopBtn) stopBtn.disabled = true;
    if (startBtn) startBtn.disabled = false;
    lastDetection = null;
    if (results) results.replaceChildren();
    // Clear stale boxes only when the user explicitly stops GPU detection.
    window.depthvisionSetYoloDetections?.([]);
    window.dispatchEvent(new CustomEvent('depthvision-yolo-detections', { detail: { source:'laptop-yolo', timestamp:new Date().toISOString(), detections:[] } }));
    setStatus("GPU mode stopped. No new camera frames will be sent.");
  }

  function getVideo() {
    return document.getElementById("cameraPreview");
  }

  function getDetections(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.detections)) return payload.detections;
    if (Array.isArray(payload?.results)) return payload.results;
    if (Array.isArray(payload?.objects)) return payload.objects;
    return [];
  }

  function normalizeBox(d, imageWidth, imageHeight) {
    let x, y, w, h;
    const box = d.bbox ?? d.box;

    if (Array.isArray(box) && box.length >= 4) {
      // Assumes [x1, y1, x2, y2], the common YOLO xyxy format.
      [x, y, w, h] = box;
      w -= x;
      h -= y;
    } else if ([d.x1, d.y1, d.x2, d.y2].every(Number.isFinite)) {
      x = d.x1; y = d.y1; w = d.x2 - d.x1; h = d.y2 - d.y1;
    } else {
      x = d.x; y = d.y; w = d.width; h = d.height;
    }

    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;

    // If the server returns normalized x/y/w/h, keep them normalized.
    const isNormalized = [x, y, w, h].every(v => v >= 0 && v <= 1);
    if (!isNormalized) {
      x /= imageWidth; w /= imageWidth;
      y /= imageHeight; h /= imageHeight;
    }

    return {
      label: String(d.label ?? d.class_name ?? d.name ?? d.class ?? "object"),
      score: Number(d.confidence ?? d.score ?? d.conf ?? 0),
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      width: Math.max(0, Math.min(1, w)),
      height: Math.max(0, Math.min(1, h))
    };
  }

  async function detectFrame() {
    if (!enabled || busy) return;
    const video = getVideo();

    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      setStatus("Waiting for the camera preview. Tap Start camera preview first.");
      return;
    }

    if (typeof window.getARCaptureActive === "function" && window.getARCaptureActive()) {
      setStatus("AR depth capture is active. Stop capture before GPU detection.");
      return;
    }

    busy = true;
    const thisRun = runId;
    requestController = new AbortController();
    const timeout = setTimeout(() => requestController?.abort(), 12000);
    try {
      const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));

      if (!canvas) {
        canvas = document.createElement("canvas");
        ctx = canvas.getContext("2d", { alpha: false });
      }
      canvas.width = width;
      canvas.height = height;
      ctx.drawImage(video, 0, 0, width, height);

      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.72));
      if (!blob) throw new Error("Could not encode camera frame.");

      const form = new FormData();
      form.append("frame", blob, "mobile-frame.jpg");

      const response = await fetch("/api/ai/detect", {
        method: "POST",
        body: form,
        cache: "no-store",
        signal: requestController.signal
      });
      // A stopped/restarted run must not publish late results from an older request.
      if (!enabled || thisRun !== runId) return;

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`API HTTP ${response.status}${detail ? ": " + detail.slice(0, 160) : ""}`);
      }

      const payload = await response.json();
      const detections = getDetections(payload)
        .map(d => normalizeBox(d, width, height))
        .filter(d => d && Number.isFinite(d.score) && d.score >= MIN_CONFIDENCE)
        .sort((a, b) => b.score - a.score);

      if (results) results.replaceChildren();

      if (!detections.length) {
        lastDetection = null;
        window.depthvisionSetYoloDetections?.([]);
        window.dispatchEvent(new CustomEvent('depthvision-yolo-detections', { detail: { source:'laptop-yolo', timestamp:new Date().toISOString(), detections:[] } }));
        setStatus("Connected to laptop AI service; no object above confidence threshold.");
        return;
      }

      lastDetection = detections[0];
      const allDetections = detections.slice(0, 8).map((d, index) => ({ ...d, id: `${String(d.label || 'object').toLowerCase()}-${index}` }));
      window.depthvisionSetYoloDetections?.(allDetections);
      window.dispatchEvent(new CustomEvent('depthvision-yolo-detections', { detail: { source:'laptop-yolo', timestamp:new Date().toISOString(), video:{width:video.videoWidth,height:video.videoHeight}, detections:allDetections } }));
      detections.slice(0, 8).forEach(d => {
        const row = document.createElement("div");
        row.textContent = `${d.label}: ${(d.score * 100).toFixed(0)}%`;
        if (results) results.appendChild(row);
      });

      setStatus(`Laptop YOLO: ${lastDetection.label} (${(lastDetection.score * 100).toFixed(0)}%)`);

      // Multi-object mode intentionally does not auto-select a single detection.
      // All boxes are passed to the UI and sampled against the current WebXR depth map.
    } catch (err) {
      if (enabled && thisRun === runId) {
        setStatus(err.name === "AbortError"
          ? "GPU detection request timed out or was cancelled. Check the laptop AI server and network."
          : `GPU detection error: ${err.message}`);
      }
    } finally {
      clearTimeout(timeout);
      busy = false;
      if (thisRun === runId) requestController = null;
    }
  }

  function start() {
    if (!consent?.checked) {
      setStatus("Please enable consent before sending camera frames to the laptop.");
      return;
    }
    const video = getVideo();
    if (!video || video.readyState < 2) {
      setStatus("Start the camera preview first.");
      return;
    }
    if (enabled) return;

    enabled = true;
    runId++;
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = false;
    setStatus("Starting laptop GPU detection...");
    detectFrame();
    timer = setInterval(detectFrame, INTERVAL_MS);
  }

  startBtn?.addEventListener("click", start);
  stopBtn?.addEventListener("click", stop);
  consent?.addEventListener("change", () => {
    if (!consent.checked) stop();
  });
  window.addEventListener("pagehide", stop);
  setStatus("GPU mode OFF. Camera frames are not being sent.");
})();
