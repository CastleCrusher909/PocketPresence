"""Tiny static dev server with caching disabled (so edits show up on reload).
Usage: python3 serve.py [port]   then open http://localhost:8137
"""
import http.server
import os
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        # like Cloudflare Pages: /how-to-play serves how-to-play.html
        p = super().translate_path(path)
        if not os.path.exists(p) and os.path.exists(p + ".html"):
            return p + ".html"
        return p

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8137
    http.server.ThreadingHTTPServer(("127.0.0.1", port), NoCache).serve_forever()
