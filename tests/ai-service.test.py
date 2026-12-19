# AI-service request-handling test (YOLO/torch stubbed). Run: pip install fastapi python-multipart pillow httpx uvicorn && python ai-service.test.py
import sys, types, os
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'ai-service'))
# Stub torch + ultralytics (heavy); everything else in main.py runs for real.
torch = types.ModuleType('torch'); torch.cuda = types.SimpleNamespace(is_available=lambda: False, get_device_name=lambda i: 'x')
class T:
    def __init__(s, v): s.v = v
    def item(s): return s.v
    def tolist(s): return s.v
    def __getitem__(s, i): return s
class FakeYOLO:
    names = {39: 'bottle'}
    def __init__(s, path): print('YOLO weights path:', path, '| exists:', os.path.exists(path))
    def predict(s, image, **kw):
        w, h = image.size
        box = types.SimpleNamespace(cls=T(39), conf=T(0.91), xyxy=T([w*0.4, h*0.05, w*0.53, h*0.87]))
        return [types.SimpleNamespace(boxes=[box])]
ul = types.ModuleType('ultralytics'); ul.YOLO = FakeYOLO
sys.modules['torch'] = torch; sys.modules['ultralytics'] = ul
os.chdir(os.path.expanduser('~'))  # start from a DIFFERENT folder to prove the path fix
import main
from fastapi.testclient import TestClient
c = TestClient(main.app)
print('health :', c.get('/health').json())
img = open(os.path.join(HERE, 'test.jpeg'), 'rb').read()
print('detect :', c.post('/detect', files={'file': ('f.jpg', img, 'image/jpeg')}).json())
codes = {
    'bad type': (c.post('/detect', files={'file': ('f.txt', b'abc', 'text/plain')}).status_code, 415),
    'corrupt': (c.post('/detect', files={'file': ('f.jpg', b'notjpeg', 'image/jpeg')}).status_code, 400),
    'empty  ': (c.post('/detect', files={'file': ('f.jpg', b'', 'image/jpeg')}).status_code, 400),
    'too big': (c.post('/detect', files={'file': ('f.jpg', b'x' * 2_000_001, 'image/jpeg')}).status_code, 413),
}
for name, (got, want) in codes.items():
    print(f'{name}: {got}')
failed = [n for n, (g, w) in codes.items() if g != w]
if failed:
    sys.exit('FAILED: ' + ', '.join(failed))
print('ai-service checks passed')
