import json, sys, urllib.request, urllib.error
B='http://127.0.0.1:3995'; ok=fail=0
def call(method, path, body=None, ctype='application/json', raw=False):
    data = body if (raw or body is None) else json.dumps(body).encode()
    req = urllib.request.Request(B+path, data=data, method=method, headers={'Content-Type': ctype} if data is not None else {})
    try:
        r = urllib.request.urlopen(req); return r.status, r.read()
    except urllib.error.HTTPError as e: return e.code, e.read()
def check(name, cond, info=''):
    global ok, fail; ok += cond; fail += (not cond); print(('PASS ' if cond else 'FAIL ')+name+('  -> '+info if info else ''))
s,b=call('GET','/api/health'); j=json.loads(b); check('GET /api/health -> 200 + version + eventCount', s==200 and j['version'].startswith('2.4') and isinstance(j['eventCount'],int), f"{j['version']}, {j['eventCount']} events")
s,b=call('GET','/api/geo/latest'); j=json.loads(b); check('GET /api/geo/latest -> 200 JSON', s==200 and 'available' in j, f"available={j['available']}")
s,b=call('POST','/api/telemetry',{"event":"api_test","sessionId":"api-1","data":{"k":1}}); check('POST /api/telemetry valid -> saved', s==200 and json.loads(b)['saved'])
s,b=call('POST','/api/telemetry',b'{not json',raw=True); check('POST /api/telemetry bad JSON -> 400', s==400, str(s))
s,b=call('POST','/api/telemetry',b'[1,2]',raw=True); check('POST /api/telemetry array -> 400', s==400, str(s))
s,b=call('POST','/api/telemetry',json.dumps({"event":"big","data":{"x":"a"*70000}}).encode(),raw=True); check('POST /api/telemetry > 64 KB -> 413', s==413, str(s))
s,b=call('GET','/api/sessions?limit=3'); j=json.loads(b); check('GET /api/sessions -> list', s==200 and isinstance(j['sessions'],list), f"{len(j['sessions'])} sessions")
s,b=call('GET','/api/sessions/api-1/events'); j=json.loads(b); check('GET /api/sessions/:id/events -> our event', s==200 and any(e['event']=='api_test' for e in j['events']))
s,b=call('GET','/api/telemetry/export?format=csv&step=all'); check('GET export csv -> 200 CSV', s==200 and b.startswith(b'id,sessionId'))
s,b=call('GET','/api/telemetry/export?format=xml'); check('GET export bad format -> 400', s==400)
s,b=call('POST','/api/ai/detect',b'x',ctype='text/plain',raw=True); check('POST /api/ai/detect not multipart -> 400', s==400, json.loads(b).get('error',''))
boundary='----dvtest'; body=(f'--{boundary}\r\nContent-Disposition: form-data; name="frame"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--{boundary}--\r\n').encode()
s,b=call('POST','/api/ai/detect',body,ctype=f'multipart/form-data; boundary={boundary}',raw=True); check('POST /api/ai/detect wrong file type -> 415', s==415, str(s))
s,b=call('DELETE','/api/health'); check('DELETE -> 405', s==405, str(s))
for path,exp in [('/',200),('/dashboard.html',200),('/vendor/leaflet/leaflet.js',200),('/data/depthvision.db',404),('/server.js',404),('/database.cjs',404),('/package.json',404),('/scripts/verify-fix.cjs',404),('/node_modules/better-sqlite3/package.json',404),('/..%2fserver.js',403),('/%2e%2e/data/depthvision.db',404),('/%E0%A4%A',400)]:
    s,b=call('GET',path); check(f'static {path} -> {exp}', s==exp, str(s))
print(f'\n{ok} passed, {fail} failed')
sys.exit(1 if fail else 0)
