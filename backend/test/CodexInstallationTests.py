"""安装器验证版本、发布包完整性和仅提取指定原生程序。"""
import base64
import hashlib
import io
import json
import tarfile
import tempfile
import unittest
from deploy import install_codex
from pathlib import Path
from unittest.mock import patch


class CodexInstallationTests(unittest.TestCase):
    def test_verified_native_binary_is_installed_executable(self):
        archive = io.BytesIO()
        content = b'native binary fixture'
        with tarfile.open(fileobj=archive, mode='w:gz') as package:
            info = tarfile.TarInfo('package/vendor/x86_64-unknown-linux-musl/bin/codex')
            info.size = len(content)
            package.addfile(info, io.BytesIO(content))
        compressed = archive.getvalue()
        metadata = {'dist': {'tarball': 'https://registry.npmjs.org/@openai/codex/-/codex-0.162.1-linux-x64.tgz',
                    'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(compressed).digest()).decode()}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(install_codex.platform, 'machine', return_value='x86_64'), \
                patch.object(install_codex, 'urlopen', side_effect=[io.BytesIO(json.dumps(metadata).encode()), io.BytesIO(compressed)]):
            destination = Path(directory) / 'codex'
            install_codex.install('0.162.1', destination)
            self.assertEqual(destination.read_bytes(), content)
            self.assertEqual(destination.stat().st_mode & 0o777, 0o755)
            self.assertEqual(list(Path(directory).iterdir()), [destination])

    def test_corrupt_package_does_not_replace_existing_executable(self):
        metadata = {'dist': {'tarball': 'https://registry.npmjs.org/@openai/codex/-/codex-0.162.1-linux-x64.tgz',
                    'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(b'expected').digest()).decode()}}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(install_codex.platform, 'machine', return_value='x86_64'), \
                patch.object(install_codex, 'urlopen', side_effect=[io.BytesIO(json.dumps(metadata).encode()), io.BytesIO(b'corrupt')]):
            destination = Path(directory) / 'codex'
            destination.write_bytes(b'previous')
            with self.assertRaisesRegex(ValueError, '完整性'):
                install_codex.install('0.162.1', destination)
            self.assertEqual(destination.read_bytes(), b'previous')

    def test_floating_version_and_unknown_architecture_do_not_download(self):
        with patch.object(install_codex, 'urlopen') as request:
            with self.assertRaises(ValueError):
                install_codex.install('latest')
            with patch.object(install_codex.platform, 'machine', return_value='unknown'):
                with self.assertRaises(ValueError):
                    install_codex.install('0.162.1')
            request.assert_not_called()
