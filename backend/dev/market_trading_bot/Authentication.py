"""环境变量配置的管理员认证与签名会话。"""
import hashlib
import hmac
import os
import secrets
import time


class Authentication:
    cookie_name = 'trading_session'
    lifetime = 28800

    def __init__(self):
        self.fallback_secret = secrets.token_hex(32)

    def configured(self):
        return bool(os.getenv('TRADING_ADMIN_USER') and os.getenv('TRADING_ADMIN_PASSWORD'))

    def signature(self, payload):
        key = os.getenv('TRADING_SESSION_SECRET') or self.fallback_secret
        return hmac.new(key.encode(), payload.encode(), hashlib.sha256).hexdigest()

    def login(self, username, password):
        return (self.configured()
                and secrets.compare_digest(username.encode(), os.environ['TRADING_ADMIN_USER'].encode())
                and secrets.compare_digest(password.encode(), os.environ['TRADING_ADMIN_PASSWORD'].encode()))

    def issue(self):
        payload = f'{int(time.time()) + self.lifetime}:{secrets.token_hex(16)}'
        return f'{payload}:{self.signature(payload)}'

    def valid(self, token):
        if not self.configured() or not token:
            return False
        try:
            expires, nonce, signature = token.split(':')
            return (int(expires) > time.time()
                    and secrets.compare_digest(signature, self.signature(f'{expires}:{nonce}')))
        except (ValueError, TypeError):
            return False
