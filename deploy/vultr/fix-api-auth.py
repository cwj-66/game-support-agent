"""Keep API auth in signed-cookie middleware; never turn API 401 into login HTML."""
from pathlib import Path
import subprocess
import time

path = Path('/etc/nginx/sites-enabled/game-support-demo').resolve()
original = path.read_text()
marker = '    # Preserve original Agent routes'
block = '''    # API access is verified by DemoAccessMiddleware and player JWT.
    location ^~ /api/ {
        proxy_pass http://127.0.0.1:15177;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_connect_timeout 5s;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }

'''
if 'location ^~ /api/' not in original:
    assert original.count(marker) == 1, 'Unexpected proxy layout; inspect before patching'
    path.with_name(path.name + '.before-api-auth-' + str(int(time.time()))).write_text(original)
    path.write_text(original.replace(marker, block + marker))
    check = subprocess.run(['nginx', '-t'])
    if check.returncode:
        path.write_text(original)
        raise SystemExit('Invalid Nginx config; restored original')
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
print('API JSON authentication route ready')
