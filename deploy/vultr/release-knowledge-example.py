"""Publish a knowledge example with prebuilt frontend assets and preserve portfolio preload links."""
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
portal = Path('/opt/chenwj-portfolio/public')
stamp = str(int(time.time()))
stage = root.parent / ('knowledge-example-stage-' + stamp)
backup = root.parent / ('before-knowledge-example-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent / 'knowledge-example.tar.gz') as archive:
    for member in archive.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    archive.extractall(stage, filter='data')
html = (stage / 'player-chat/dist/index.html').read_text()
js = re.findall(r'(?:src|href)="(/assets/[^" ]+\.js)"', html)
css = re.findall(r'href="(/assets/[^" ]+\.css)"', html)
assert js and css
preload = ''.join(f'<link rel="modulepreload" crossorigin href="{path}" data-demo-preload>' for path in js)
preload += ''.join(f'<link rel="preload" as="style" crossorigin href="{path}" data-demo-preload>' for path in css)
updates = [(file, root / file.relative_to(stage)) for file in stage.rglob('*') if file.is_file()]
previous = {}
for index, (_, destination) in enumerate(updates):
    if destination.exists():
        saved = backup / str(index)
        shutil.copy2(destination, saved)
        previous[destination] = saved
pages = {}
for name in ('login.html', 'index.html', 'game.html', 'loading.html'):
    path = portal / name
    if path.exists():
        pages[path] = path.read_text()
        shutil.copy2(path, backup / name)
container = 'game-support-server-player-chat-1'
image = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}}', container], text=True).strip()
tag = subprocess.check_output(['docker', 'inspect', '-f', '{{.Config.Image}}', container], text=True).strip()
subprocess.run(['docker', 'tag', image, 'knowledge-example-rollback:' + stamp], check=True)
try:
    for source, destination in updates:
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        destination.chmod(0o644)
    dockerfile = stage / 'Dockerfile.example'
    dockerfile.write_text('FROM knowledge-example-rollback:' + stamp + '\nCOPY player-chat/dist/ /usr/share/nginx/html/\n')
    subprocess.run(['docker', 'build', '-f', str(dockerfile), '-t', tag, str(stage)], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'player-chat'], cwd=root, check=True)
    subprocess.run(['docker', 'exec', container, 'nginx', '-t'], check=True)
    for path, original in pages.items():
        text = re.sub(r'<link\b[^>]*\bdata-demo-preload[^>]*>', '', original)
        assert '</head>' in text
        path.write_text(text.replace('</head>', preload + '</head>', 1))
except Exception:
    for destination, saved in previous.items():
        shutil.copy2(saved, destination)
    for path, original in pages.items():
        path.write_text(original)
    subprocess.run(['docker', 'tag', image, tag], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', 'player-chat'], cwd=root, check=True)
    raise
print('Knowledge example released. Backup:', backup, flush=True)
