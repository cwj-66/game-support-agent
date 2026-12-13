"""Use HTTP/1.1 upstream so gzip_static can negotiate encoded build assets."""
from pathlib import Path
import re
import subprocess
import time

path = Path('/etc/nginx/sites-enabled/game-support-demo').resolve()
original = path.read_text()
def update(match):
    body = match[1]
    if 'proxy_http_version 1.1;' not in body:
        body += '\n        proxy_http_version 1.1;\n        proxy_set_header Connection "";'
    return 'location ^~ /assets/ {' + body + '\n    }'
modified, count = re.subn(r'location \^~ /assets/ \{(.*?)\n    \}', update, original, flags=re.S)
assert count == 1
if modified != original:
    path.with_name(path.name + '.before-asset-compression-' + str(int(time.time()))).write_text(original)
    path.write_text(modified)
    try:
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
    except Exception:
        path.write_text(original)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        raise
print('Public asset proxy uses HTTP/1.1; private routes and API auth preserved.')
