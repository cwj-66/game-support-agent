"""Release ticket routing and prebuilt UI, retaining exact runtime dependencies and rollback images."""
from pathlib import Path
import json
import re
import shutil
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
stamp = str(int(time.time()))
stage = root.parent / ('ticket-routing-stage-' + stamp)
backup = root.parent / ('before-ticket-routing-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent / 'ticket-routing.tar.gz') as archive:
    for member in archive.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    archive.extractall(stage, filter='data')
updates = [(path, root / path.relative_to(stage)) for path in stage.rglob('*') if path.is_file()]
previous = {}
for i, (_, target) in enumerate(updates):
    previous[str(target)] = None
    if target.exists():
        saved = backup / str(i)
        shutil.copy2(target, saved)
        previous[str(target)] = str(saved)
images = {}
for service in ('agent-api', 'player-chat'):
    container = 'game-support-server-' + service + '-1'
    image = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}}', container], text=True).strip()
    tag = subprocess.check_output(['docker', 'inspect', '-f', '{{.Config.Image}}', container], text=True).strip()
    rollback = 'ticket-routing-rollback-' + service + ':' + stamp
    subprocess.run(['docker', 'tag', image, rollback], check=True)
    images[service] = {'image': image, 'tag': tag, 'rollback': rollback}
pages = {}
for name in ('login.html', 'index.html', 'game.html', 'loading.html'):
    path = Path('/opt/chenwj-portfolio/public') / name
    if path.exists():
        pages[path] = path.read_text()
        shutil.copy2(path, backup / name)
(backup / 'manifest.json').write_text(json.dumps({'files': previous, 'images': images}))
try:
    # Additive schema only; retains every existing ticket. The table can safely remain after rollback.
    migration = "from app.core.mysql_db import get_mysql_conn\nwith get_mysql_conn() as conn:\n    with conn.cursor() as cur:\n        cur.execute('CREATE TABLE IF NOT EXISTS ticket_routing (ticket_id VARCHAR(64) PRIMARY KEY, payload JSON NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4')\n"
    subprocess.run(['docker', 'exec', '-i', 'game-support-server-agent-api-1', 'python', '-'],
                   input=migration, text=True, check=True)
    for source, target in updates:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o644)
    backend = [path.relative_to(stage).as_posix() for path, _ in updates if path.relative_to(stage).parts[0] == 'app']
    for service in images:
        dockerfile = stage / ('Dockerfile.' + service)
        copies = ''.join(f'COPY {path} /app/{path}\n' for path in backend) if service == 'agent-api' else 'COPY player-chat/dist/ /usr/share/nginx/html/\n'
        dockerfile.write_text('FROM ' + images[service]['rollback'] + '\n' + copies)
        subprocess.run(['docker', 'build', '-f', str(dockerfile), '-t', images[service]['tag'], str(stage)], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'agent-api', 'player-chat'], cwd=root, check=True)
    subprocess.run(['docker', 'exec', 'game-support-server-player-chat-1', 'nginx', '-t'], check=True)
    html = (stage / 'player-chat/dist/index.html').read_text()
    js = re.findall(r'(?:src|href)="(/assets/[^" ]+\.js)"', html)
    css = re.findall(r'href="(/assets/[^" ]+\.css)"', html)
    assert js and css
    preload = ''.join(f'<link rel="modulepreload" crossorigin href="{path}" data-demo-preload>' for path in js)
    preload += ''.join(f'<link rel="preload" as="style" crossorigin href="{path}" data-demo-preload>' for path in css)
    for path, original in pages.items():
        text = re.sub(r'<link\b[^>]*\bdata-demo-preload[^>]*>', '', original)
        path.write_text(text.replace('</head>', preload + '</head>', 1))
except Exception:
    for target, saved in previous.items():
        if saved:
            shutil.copy2(saved, target)
        elif Path(target).exists():
            Path(target).unlink()
    for path, original in pages.items():
        path.write_text(original)
    for old in images.values():
        subprocess.run(['docker', 'tag', old['image'], old['tag']], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'agent-api', 'player-chat'], cwd=root, check=True)
    raise
print('Ticket routing released. Backup:', backup, flush=True)
