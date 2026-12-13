"""Authorize only the critical PIN script by content hash in the live server."""
from pathlib import Path
import shutil
import subprocess
import time

path = Path('/opt/chenwj-portfolio/server.py')
original = path.read_text()
updated = original
if 'script_sources =' not in updated:
    updated = updated.replace('        style_sources = "\'self\'"', '        style_sources = "\'self\'"\n        script_sources = "\'self\'"', 1)
    marker = '        self.send_header(\'Content-Security-Policy\','
    addition = '''            for inline_script in re.findall(rb'<script\\b[^>]*\\bdata-pin-bootstrap="20261006"[^>]*>(.*?)</script>', body, re.DOTALL | re.IGNORECASE):
                digest = base64.b64encode(hashlib.sha256(inline_script).digest()).decode('ascii')
                script_sources += " 'sha256-" + digest + "'"
'''
    assert marker in updated
    updated = updated.replace(marker, addition + marker, 1)
    updated = updated.replace('; script-src \'self\'; img-src', '; script-src " + script_sources + "; img-src', 1)
updated = updated.replace('hashlib.sha256(inline_script).digest()', 'hashlib.sha256(inline_script.replace(b"\\r\\n", b"\\n").replace(b"\\r", b"\\n")).digest()')
assert 'data-pin-bootstrap="20261006"' in updated and '; script-src " + script_sources +' in updated
compile(updated, str(path), 'exec')
backup = path.with_name('server-before-pin-csp-' + str(int(time.time())) + '.py')
shutil.copy2(path, backup)
try:
    path.write_text(updated)
    subprocess.run(['systemctl', 'restart', 'chenwj-portfolio'], check=True)
    subprocess.run(['systemctl', 'is-active', 'chenwj-portfolio'], check=True)
except Exception:
    path.write_text(original)
    subprocess.run(['systemctl', 'restart', 'chenwj-portfolio'], check=True)
    raise
print('PIN script hash authorization active. Backup:', backup)
