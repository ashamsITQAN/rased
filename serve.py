"""Serves the repository on this computer only (127.0.0.1) for Rased, the recitation timing tool, telling the browser to check
every file again each time (Cache-Control: no-cache), so that an updated tool is never run from an old copy.
Usage, from the repository's root: python serve.py [port] (the page: http://localhost:8771/)"""
import http.server
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8771
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
