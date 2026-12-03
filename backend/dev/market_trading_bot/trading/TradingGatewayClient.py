import json
import re

from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request


class TradingGatewayClient:
    """Synchronous gateway client. Never retries authentication or money operations."""

    READ_ACTIONS = frozenset({
        "funds", "holdings", "positions", "positionSummary", "shareholders",
        "orderAccounts", "capacity", "orders", "records", "bankCards",
        "bankFunds", "bankBalance",
    })
    WRITE_ACTIONS = frozenset({"submitOrder", "cancelOrder", "cancelOrders", "bankTransfer"})

    class Error(RuntimeError):
        def __init__(self, code, *, outcome=None, request_id=None, client_request_id=None):
            super().__init__(code)
            self.code = code
            self.outcome = outcome
            self.request_id = request_id
            self.client_request_id = client_request_id

    class _NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, request, file_pointer, code, message, headers, new_url):
            return None

    def __init__(self, base_url, token, timeout=70):
        url = urlsplit(base_url)
        if (url.scheme not in {"http", "https"} or not url.hostname or url.username
                or url.password or url.query or url.fragment or url.path not in {"", "/"}):
            raise ValueError("Gateway URL must be an HTTP(S) origin")
        if not isinstance(token, str) or len(token) < 32 or "\r" in token or "\n" in token:
            raise ValueError("Gateway token must contain at least 32 characters")
        if timeout <= 0:
            raise ValueError("Gateway timeout must be positive")
        self.base_url = base_url.rstrip("/")
        self._token = token
        self.timeout = timeout
        # Never send the account password or access token to an environment HTTP proxy.
        self._opener = build_opener(ProxyHandler({}), self._NoRedirect())

    def login(self, account, password, *, idle_lock_enabled=True):
        return self._request("login", {
            "credentials": {"account": account, "password": password},
            "idleLockEnabled": idle_lock_enabled,
        })

    def status(self):
        return self._request("status", method="GET")

    def logout(self, session_id):
        return self._request("logout", {"sessionId": session_id})

    def query(self, action, session_id, **parameters):
        if action not in self.READ_ACTIONS:
            raise ValueError("Unsupported read action")
        return self._request(action, {**parameters, "sessionId": session_id})

    def execute(self, action, payload):
        """Caller supplies and retains clientRequestId; uncertain results require reconciliation."""
        if action not in self.WRITE_ACTIONS:
            raise ValueError("Unsupported write action")
        if not isinstance(payload, dict) or not payload.get("clientRequestId"):
            raise ValueError("Writes require a caller-owned clientRequestId")
        return self._request(action, payload)

    @staticmethod
    def _safe_code(value):
        return value if isinstance(value, str) and re.fullmatch(r"[A-Z_]{1,64}", value) else "GATEWAY_ERROR"

    def _request(self, action, payload=None, method="POST"):
        writing = action in self.WRITE_ACTIONS
        client_request_id = payload.get("clientRequestId") if writing else None
        body = None if method == "GET" else json.dumps(payload).encode("utf-8")
        request = Request(
            f"{self.base_url}/v1/{action}", data=body, method=method,
            headers={"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"},
        )
        try:
            try:
                response = self._opener.open(request, timeout=self.timeout)
            except HTTPError as error:
                response = error
            with response:
                # A redirected credential-bearing request must never be accepted.
                if 300 <= response.status < 400 or response.geturl() != request.full_url:
                    raise self.Error("UNEXPECTED_REDIRECT", outcome="unknown" if writing else None,
                                     client_request_id=client_request_id)
                status = response.status
                raw = response.read(8 * 1024 * 1024 + 1)
                if len(raw) > 8 * 1024 * 1024:
                    raise ValueError("Response limit exceeded")
                data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError("Invalid envelope")
            if status == 200 and data.get("ok") is True and "data" in data:
                return data["data"]
            error = data.get("error")
            if not isinstance(error, dict):
                raise ValueError("Invalid error envelope")
            raise self.Error(
                self._safe_code(error.get("code")),
                outcome=(error.get("outcome") if error.get("outcome") in {"unknown", "rejected"}
                         else "unknown" if status >= 500 else "rejected") if writing else None,
                request_id=error.get("requestId"), client_request_id=client_request_id,
            )
        except self.Error:
            raise
        except (HTTPException, OSError, URLError, ValueError):
            raise self.Error(
                "GATEWAY_UNAVAILABLE_OR_INVALID_RESPONSE", outcome="unknown" if writing else None,
                client_request_id=client_request_id,
            ) from None
