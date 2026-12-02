import json
import threading
import unittest

from http.server import BaseHTTPRequestHandler, HTTPServer
from market_trading_bot.trading.TradingGatewayClient import TradingGatewayClient
from unittest.mock import patch
from urllib.error import URLError


class TradingGatewayClientTests(unittest.TestCase):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *arguments):
            pass

        def do_GET(self):
            self.respond()

        def do_POST(self):
            self.respond()

        def respond(self):
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length)) if length else None
            self.server.calls.append((self.path, self.headers.get("Authorization"), body))
            status, payload = self.server.reply
            self.send_response(status)
            if status == 302:
                self.send_header("Location", "/redirect-target")
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(payload).encode())

    def setUp(self):
        self.server = HTTPServer(("127.0.0.1", 0), self.Handler)
        self.server.calls = []
        self.server.reply = (200, {"ok": True, "data": {"phase": "ready", "sessionId": "session-fixture"}})
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.client = TradingGatewayClient(f"http://127.0.0.1:{self.server.server_port}", "fixture-token-" * 3)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def test_login_and_queries_use_authenticated_json(self):
        self.assertEqual(self.client.login("10000001", "fixture-only")["phase"], "ready")
        self.client.query("funds", "session-fixture")
        self.client.status()
        self.client.logout("session-fixture")
        self.assertEqual([row[0] for row in self.server.calls], ["/v1/login", "/v1/funds", "/v1/status", "/v1/logout"])
        self.assertTrue(all(row[1] == "Bearer " + "fixture-token-" * 3 for row in self.server.calls))
        self.assertEqual(self.server.calls[1][2], {"sessionId": "session-fixture"})

    def test_rejects_write_through_query(self):
        with self.assertRaises(ValueError):
            self.client.query("submitOrder", "session-fixture")
        self.assertEqual(self.server.calls, [])

    def test_write_requires_caller_request_id(self):
        with self.assertRaises(ValueError):
            self.client.execute("submitOrder", {})
        self.assertEqual(self.server.calls, [])

    def test_preserves_write_request_id_and_uncertain_outcome(self):
        self.server.reply = (504, {"ok": False, "error": {"code": "REQUEST_TIMEOUT", "outcome": "unknown", "requestId": "gateway-fixture"}})
        with self.assertRaises(TradingGatewayClient.Error) as result:
            self.client.execute("submitOrder", {"clientRequestId": "order-fixture"})
        self.assertEqual(result.exception.outcome, "unknown")
        self.assertEqual(result.exception.client_request_id, "order-fixture")
        self.assertEqual(result.exception.request_id, "gateway-fixture")
        self.assertEqual(len(self.server.calls), 1)

    def test_transport_failure_never_retries_write(self):
        with patch.object(self.client._opener, "open", side_effect=URLError("sensitive raw error")) as call:
            with self.assertRaises(TradingGatewayClient.Error) as result:
                self.client.execute("submitOrder", {"clientRequestId": "order-fixture"})
        self.assertEqual(call.call_count, 1)
        self.assertEqual(result.exception.outcome, "unknown")
        self.assertNotIn("sensitive", str(result.exception))

    def test_redirect_is_not_followed(self):
        self.server.reply = (302, {})
        with self.assertRaises(TradingGatewayClient.Error) as result:
            self.client.login("10000001", "fixture-only")
        self.assertEqual(str(result.exception), "UNEXPECTED_REDIRECT")
        self.assertEqual(len(self.server.calls), 1)

    def test_malformed_response_never_looks_like_success(self):
        self.server.reply = (200, {"ok": True})
        with self.assertRaises(TradingGatewayClient.Error):
            self.client.status()

    def test_disallowed_write_has_rejected_outcome(self):
        self.server.reply = (403, {"ok": False, "error": {"code": "WRITES_DISABLED"}})
        with self.assertRaises(TradingGatewayClient.Error) as result:
            self.client.execute("cancelOrder", {"clientRequestId": "cancel-fixture"})
        self.assertEqual(result.exception.outcome, "rejected")

    def test_raw_server_message_is_not_exposed(self):
        self.server.reply = (502, {"ok": False, "error": {"code": "secret password", "message": "fixture-only"}})
        with self.assertRaises(TradingGatewayClient.Error) as result:
            self.client.status()
        self.assertEqual(str(result.exception), "GATEWAY_ERROR")

    def test_validates_origin_and_token(self):
        for url in ["file:///tmp/test", "http://user:password@localhost", "http://localhost/path", "http://localhost?query"]:
            with self.assertRaises(ValueError):
                TradingGatewayClient(url, "fixture-token-" * 3)
        with self.assertRaises(ValueError):
            TradingGatewayClient("http://localhost", "short")
