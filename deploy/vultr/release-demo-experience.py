"""Publish targeted Demo fixes, preserving live data/configuration and rollback images."""
from pathlib import Path
import json
import shutil
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
portal = Path('/opt/chenwj-portfolio/public/portfolio-assets')
stamp = str(int(time.time()))
stage = root.parent / ('demo-experience-stage-' + stamp)
backup = root.parent / ('before-demo-experience-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent / 'demo-experience.tar.gz') as bundle:
    for member in bundle.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    bundle.extractall(stage, filter='data')
updates = [(file, root / file.relative_to(stage)) for file in stage.rglob('*') if file.is_file()]
for name in ('app.js', 'login-four.js'):
    updates.append((stage / 'deploy/portfolio' / name, portal / name))
previous = {}
for index, (_, destination) in enumerate(updates):
    if destination.exists():
        saved = backup / str(index)
        shutil.copy2(destination, saved)
        previous[destination] = saved
images = {}
for service in ('agent-api', 'player-chat'):
    container = 'game-support-server-' + service + '-1'
    image = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}}', container], text=True).strip()
    tag = subprocess.check_output(['docker', 'inspect', '-f', '{{.Config.Image}}', container], text=True).strip()
    images[service] = (image, tag)
    subprocess.run(['docker', 'tag', image, 'demo-experience-rollback-' + service + ':' + stamp], check=True)
(backup / 'manifest.json').write_text(json.dumps({str(key): str(value) for key, value in previous.items()}, indent=2))
try:
    for source, destination in updates:
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        destination.chmod(0o644)
    subprocess.run(['docker', 'compose', 'build', 'agent-api', 'player-chat'], cwd=root, check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'agent-api', 'player-chat'], cwd=root, check=True)
except Exception:
    for destination, saved in previous.items():
        shutil.copy2(saved, destination)
    for image, tag in images.values():
        subprocess.run(['docker', 'tag', image, tag], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', 'agent-api', 'player-chat'], cwd=root, check=True)
    raise
print('Demo experience fixes released. Backup:', backup, flush=True)
