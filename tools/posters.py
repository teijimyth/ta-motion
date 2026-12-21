"""Render one still image per look into posters/ (used as thumbnails and while an engine loads).
Run from the repo root after changing looks.js:   python3 tools/posters.py
Needs: pip install playwright pillow, and Chrome (set CHROME to its path if it is not /usr/bin/google-chrome)."""
import asyncio, base64, io, os, threading, functools, http.server, socketserver
from playwright.async_api import async_playwright
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
AT = {'dopa': 0.16, 'adhd': 0.3, 'smc': 0.22}  # where in the loop each piece's still is taken (0..1)

def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    h = functools.partial(Quiet, directory=ROOT)
    s = socketserver.TCPServer(('127.0.0.1', 0), h)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s, 'http://127.0.0.1:%d' % s.server_address[1]

async def main():
    srv, base = serve()
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1356, 'height': 767})
        await pg.goto(base + '/tools/looks.html')
        pieces = await pg.evaluate('window.TA_LOOKS')
        for pc in pieces:
            loaded = None
            for look in pc['looks']:
                if not look.get('settings'):
                    continue
                engine = look.get('engine') or pc['engine']   # a look can name its own engine
                if engine != loaded:
                    await pg.goto(base + '/' + engine + '?embed=' + pc['id'])
                    await pg.wait_for_function('window.TA && window.TA.ready', timeout=60000)
                    loaded = engine
                await pg.evaluate('(s)=>{TA.apply(s);TA.play(false);}', look['settings'])
                await pg.wait_for_timeout(1500 if engine.endswith('logo.html') else 200)
                if engine.endswith('logo.html'):
                    data = await pg.evaluate("()=>{const e=TALab.engine;e.setSize(1280);e.reset();const fps=+TALab.params.fps||12,t0=e.introLength()+1;for(let i=24;i>=0;i--)e.renderAt(t0-i/fps);return e.canvas.toDataURL('image/png');}")
                else:
                    data = await pg.evaluate("(k)=>{const t=TA.loop*k;for(let i=6;i>=0;i--)TA.frame(Math.max(0,t-i/24));return TA.canvas.toDataURL('image/png');}", AT.get(pc['id'], 0.25))
                im = Image.open(io.BytesIO(base64.b64decode(data.split(',')[1]))).convert('RGBA')
                im.thumbnail((1032, 1032))
                out = os.path.join(ROOT, 'posters', '%s-%s.webp' % (pc['id'], look['n'].lower()))
                im.save(out, 'WEBP', quality=82)
                print(os.path.relpath(out, ROOT), im.size)
        await b.close()
    srv.shutdown()

asyncio.run(main())
