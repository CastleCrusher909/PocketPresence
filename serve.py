"""Tiny static dev server with caching disabled (so edits show up on reload).
Usage: python3 serve.py [port]   then open http://localhost:8137
"""
import http.server
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8137
    http.server.ThreadingHTTPServer(("127.0.0.1", port), NoCache).serve_forever()
