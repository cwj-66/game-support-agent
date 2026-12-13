"""Publish the verified seven fixes with file and frontend-image rollback backups."""
from pathlib import Path
import hashlib
import json
import shutil
import subprocess
import tarfile
import time
import urllib.request

root = Path('/opt/game-support-deploy/game-support-agent')
portal = Path('/opt/chenwj-portfolio')
stage = Path('/opt/game-support-deploy/seven-fixes-stage')
archive = Path('/opt/game-support-deploy/seven-fixes.tar.gz')
stamp = str(int(time.time()))
backup = root.parent / ('before-seven-fixes-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(archive) as bundle:
    for member in bundle.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    bundle.extractall(stage, filter='data')
updates = {
    stage / 'deploy/portfolio/server.py': portal / 'server.py',
    stage / 'deploy/portfolio/login.html': portal / 'public/login.html',
    stage / 'deploy/portfolio/login-four.js': portal / 'public/portfolio-assets/login-four.js',
    stage / 'deploy/portfolio/app.js': portal / 'public/portfolio-assets/app.js',
}
for name in ('src/main.jsx', 'src/AccessGate.jsx', 'src/layout/PlayerLayout.jsx', 'src/pages/ChatPage.jsx'):
    updates[stage / 'player-chat' / name] = root / 'player-chat' / name
for file in (stage / 'player-chat/dist').rglob('*'):
    if file.is_file():
        updates[file] = root / 'player-chat/dist' / file.relative_to(stage / 'player-chat/dist')
container = 'game-support-server-player-chat-1'
old_image = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}}', container], text=True).strip()
image_tag = subprocess.check_output(['docker', 'inspect', '-f', '{{.Config.Image}}', container], text=True).strip()
subprocess.run(['docker', 'tag', old_image, 'game-support-seven-fixes-rollback:' + stamp], check=True)
previous = {}
for number, destination in enumerate(updates.values()):
    if destination.exists():
        stored = backup / str(number)
        shutil.copy2(destination, stored)
        previous[destination] = stored
compile((stage / 'deploy/portfolio/server.py').read_text(encoding='utf-8-sig'), 'server.py', 'exec')
try:
    for source, destination in updates.items():
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_name(destination.name + '.seven-fixes.tmp')
        shutil.copyfile(source, temporary)
        temporary.chmod(0o644)
        temporary.replace(destination)
    subprocess.run(['docker', 'compose', 'build', 'player-chat'], cwd=root, check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', 'player-chat'], cwd=root, check=True)
    subprocess.run(['systemctl', 'restart', 'chenwj-portfolio'], check=True)
    for _ in range(20):
        try:
            with urllib.request.urlopen('http://127.0.0.1:15176/health', timeout=3) as response:
                assert response.status == 200
            with urllib.request.urlopen('http://127.0.0.1:15177/api/v1/access/status', timeout=3) as response:
                assert response.status == 200
            break
        except Exception:
            time.sleep(1)
    else:
        raise RuntimeError('Services failed to become ready')
except Exception:
    for destination, stored in previous.items():
        shutil.copy2(stored, destination)
    subprocess.run(['docker', 'tag', old_image, image_tag], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', 'player-chat'], cwd=root, check=True)
    subprocess.run(['systemctl', 'restart', 'chenwj-portfolio'], check=True)
    raise
(backup / 'manifest.json').write_text(json.dumps({str(k): str(v) for k, v in previous.items()}, indent=2))
print('Seven fixes deployed; rollback backup:', backup)
