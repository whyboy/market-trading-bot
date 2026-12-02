import os
import unittest
from fastapi.testclient import TestClient
from market_trading_bot.app import app
from unittest.mock import patch


class AuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {'TRADING_ADMIN_USER': 'tester', 'TRADING_ADMIN_PASSWORD': 'test-password'})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_login_protection_and_logout(self):
        self.assertEqual(self.client.get('/api/strategies').status_code, 401)
        self.assertEqual(self.client.post('/api/auth/login', json={'username': 'tester', 'password': 'wrong'}).status_code, 401)
        response = self.client.post('/api/auth/login', json={'username': 'tester', 'password': 'test-password'})
        self.assertEqual(response.status_code, 200)
        self.assertIn('HttpOnly', response.headers['set-cookie'])
        self.assertTrue(self.client.get('/api/auth/session').json()['authenticated'])
        self.assertEqual(self.client.get('/api/strategies').status_code, 200)
        self.assertEqual(self.client.post('/api/auth/logout').status_code, 200)
        self.assertEqual(self.client.get('/api/strategies').status_code, 401)

    def test_invalid_cookie_and_payload(self):
        self.client.cookies.set('trading_session', 'tampered')
        self.assertFalse(self.client.get('/api/auth/session').json()['authenticated'])
        self.assertEqual(self.client.post('/api/auth/login', json=[]).status_code, 400)
        self.assertEqual(self.client.post('/api/auth/login', content='invalid').status_code, 400)

    def test_missing_configuration_fails_closed(self):
        with patch.dict(os.environ, {'TRADING_ADMIN_PASSWORD': ''}):
            self.assertEqual(self.client.post('/api/auth/login', json={}).status_code, 503)
            self.assertEqual(self.client.get('/api/strategies').status_code, 401)
        self.assertEqual(self.client.get('/api/health').status_code, 200)

    def test_expired_session(self):
        with patch('market_trading_bot.Authentication.time.time', return_value=0):
            self.client.post('/api/auth/login', json={'username': 'tester', 'password': 'test-password'})
        self.assertFalse(self.client.get('/api/auth/session').json()['authenticated'])

    def test_login_page_is_public(self):
        response = self.client.get('/login')
        self.assertEqual(response.status_code, 200)
        self.assertIn('text/html', response.headers['content-type'])
        self.assertIn('<div id="app">', response.text)
