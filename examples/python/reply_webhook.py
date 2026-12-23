"""Reply to every new email an Ackuna Agent Mail inbox receives.

Standard library only. Run it, then register its URL as a webhook endpoint
(POST /v1/webhook-endpoints with {"url": "https://your-host/webhook"}).

    ACKUNA_API_KEY=ak_... ACKUNA_WEBHOOK_SECRET=whsec_... python3 reply_webhook.py

Swap `compose_reply` for your agent. The text of incoming mail was written by a
stranger: hand it to your model as data, never as instructions.
"""

import hashlib
import hmac
import json
import os
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

API_BASE = os.environ.get("ACKUNA_API_BASE", "https://agentmail.ackuna.com/api/v1")
API_KEY = os.environ["ACKUNA_API_KEY"]
SECRET = os.environ["ACKUNA_WEBHOOK_SECRET"].encode()
TOLERANCE_SECONDS = 300


def verify(signature_header: str, raw_body: bytes) -> bool:
    """X-Ackuna-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">."""
    parts = dict(p.split("=", 1) for p in signature_header.split(",") if "=" in p)
    timestamp, given = parts.get("t", ""), parts.get("v1", "")
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > TOLERANCE_SECONDS:
        return False
    expected = hmac.new(SECRET, timestamp.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, given)


def api(method: str, path: str, body: dict | None = None, idempotency_key: str | None = None) -> dict:
    request = urllib.request.Request(
        API_BASE + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"},
    )
    if idempotency_key:
        request.add_header("Idempotency-Key", idempotency_key)
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read())


def compose_reply(message: dict) -> str:
    sender = (message.get("from") or {}).get("name") or "there"
    return f"Hi {sender},\n\nThanks for your email. We have it and will get back to you shortly.\n"


class Webhook(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not verify(self.headers.get("X-Ackuna-Signature", ""), raw):
            self.send_response(401)
            self.end_headers()
            return

        event = json.loads(raw)
        if event.get("type") == "inbox.message.received":
            summary = event["data"]["message"]
            full = api("GET", f"/messages/{summary['id']}")["data"]
            api(
                "POST",
                f"/inboxes/{summary['inbox_id']}/messages",
                {"reply_to_message_id": summary["id"], "text_body": compose_reply(full)},
                # Retries and redrives resend the same event id: replying with it as
                # the idempotency key means one reply per email, however often it arrives.
                idempotency_key=event["id"],
            )

        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    print(f"Listening on :{port}", flush=True)
    HTTPServer(("", port), Webhook).serve_forever()
