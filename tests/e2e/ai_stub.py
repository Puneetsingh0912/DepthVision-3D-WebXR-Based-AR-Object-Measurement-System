# Real ai-service/main.py FastAPI app; only torch + the YOLO model are stubbed (returns fixed boxes).
import sys, types, os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'ai-service'))
torch = types.ModuleType('torch'); torch.cuda = types.SimpleNamespace(is_available=lambda: False, get_device_name=lambda i: 'x')
class T:
    def __init__(s, v): s.v = v
    def item(s): return s.v
    def tolist(s): return s.v
    def __getitem__(s, i): return s
class FakeYOLO:
    names = {39: 'bottle', 56: 'chair'}
    def __init__(s, path): pass
    def predict(s, image, **kw):
        w, h = image.size
        mk = lambda c, conf, x0, y0, x1, y1: types.SimpleNamespace(cls=T(c), conf=T(conf), xyxy=T([w*x0, h*y0, w*x1, h*y1]))
        return [types.SimpleNamespace(boxes=[mk(39, 0.91, 0.40, 0.05, 0.53, 0.87), mk(56, 0.78, 0.05, 0.30, 0.25, 0.90)])]
ul = types.ModuleType('ultralytics'); ul.YOLO = FakeYOLO
sys.modules['torch'] = torch; sys.modules['ultralytics'] = ul
import main, uvicorn
uvicorn.run(main.app, host='127.0.0.1', port=8001, log_level='warning')
