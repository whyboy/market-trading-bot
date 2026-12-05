"""从 OpenAI 官方 npm 发布包安装固定版本的 Linux Codex 原生程序。"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import platform
import re
import shutil
import tarfile
import tempfile
from pathlib import Path
from urllib.request import urlopen


def install(version, destination=Path('/usr/local/bin/codex')):
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('必须指定完整的 Codex 版本号')
    architectures = {'x86_64': ('x64', 'x86_64'), 'aarch64': ('arm64', 'aarch64')}
    if platform.machine() not in architectures:
        raise ValueError('仅支持 Linux x86_64 与 aarch64')
    package_arch, binary_arch = architectures[platform.machine()]
    with urlopen(f'https://registry.npmjs.org/@openai/codex/{version}-linux-{package_arch}', timeout=60) as response:
        metadata = json.load(response)
    url = f'https://registry.npmjs.org/@openai/codex/-/codex-{version}-linux-{package_arch}.tgz'
    if metadata['dist']['tarball'] != url:
        raise ValueError('Codex 发布包地址不符合固定版本约定')
    algorithm, _, expected = metadata['dist']['integrity'].partition('-')
    if algorithm != 'sha512':
        raise ValueError('Codex 发布包未提供 SHA-512 完整性摘要')
    binary_name = f'package/vendor/{binary_arch}-unknown-linux-musl/bin/codex'
    with tempfile.TemporaryFile() as archive:
        digest = hashlib.sha512()
        with urlopen(url, timeout=120) as response:
            for chunk in iter(lambda: response.read(1024 * 1024), b''):
                digest.update(chunk)
                archive.write(chunk)
        if not hmac.compare_digest(digest.digest(), base64.b64decode(expected, validate=True)):
            raise ValueError('Codex 发布包完整性校验失败')
        archive.seek(0)
        with tarfile.open(fileobj=archive, mode='r:gz') as package:
            member = package.getmember(binary_name)
            if not member.isfile():
                raise ValueError('Codex 原生程序不是普通文件')
            temporary = None
            try:
                with package.extractfile(member) as source, tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as output:
                    temporary = output.name
                    shutil.copyfileobj(source, output)
                os.chmod(temporary, 0o755)
                os.replace(temporary, destination)
            finally:
                if temporary and os.path.exists(temporary):
                    os.unlink(temporary)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('version')
    install(parser.parse_args().version)
