"""Private loopback origin serving only compiled assets and the telemetry projection."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import time

feed = Path('feed/voyage.json')
assets = {'/': (Path('www/live.html'), 'text/html; charset=utf-8')}
for path in Path('www/assets').iterdir():
    if path.suffix in {'.css', '.js'} and not path.is_symlink():
        assets['/assets/' + path.name] = (path, 'text/css' if path.suffix == '.css' else 'text/javascript')


class View(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(4)

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == '/api/v1/voyage':
            if not feed.is_file() or not 0 <= time.time() - feed.stat().st_mtime <= 20:
                self.send_error(503)
                return
            source, mime = feed, 'application/json'
        elif self.path in assets:
            source, mime = assets[self.path]
        else:
            self.send_error(404)
            return
        data = source.read_bytes()
        self.send_response(200)
        self.send_header('Cache-Control', 'private, no-store')
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(data)


if __name__ == '__main__':
    HTTPServer(('127.0.0.1', 18444), View).serve_forever()
