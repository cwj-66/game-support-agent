"""Publish deep-link authentication and reply polish with rollback."""
from pathlib import Path
import importlib.util
import shutil
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
stamp = str(int(time.time()))
stage = root.parent / ('deep-link-stage-' + stamp)
backup = root.parent / ('before-deep-link-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent / 'deep-link.tar.gz') as archive:
    for member in archive.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    archive.extractall(stage, filter='data')
spec = importlib.util.spec_from_file_location('auth_patch', stage / 'deploy/vultr/deep-link-auth.py')
patch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch)
nginx = Path('/etc/nginx/sites-enabled/game-support-demo').resolve()
original = nginx.read_text()
modified = patch.patch_config(original)
shutil.copy2(nginx, backup / 'nginx.conf')
updates = [(file, root / file.relative_to(stage)) for file in stage.rglob('*') if file.is_file()]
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
    subprocess.run(['docker', 'tag', image, 'deep-link-rollback-' + service + ':' + stamp], check=True)
try:
    for source, destination in updates:
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        destination.chmod(0o644)
    subprocess.run(['docker', 'compose', 'build', 'agent-api', 'player-chat'], cwd=root, check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'agent-api', 'player-chat'], cwd=root, check=True)
    nginx.write_text(modified)
    subprocess.run(['nginx', '-t'], check=True)
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
except Exception:
    nginx.write_text(original)
    for destination, saved in previous.items():
        shutil.copy2(saved, destination)
    for image, tag in images.values():
        subprocess.run(['docker', 'tag', image, tag], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', 'agent-api', 'player-chat'], cwd=root, check=True)
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
    raise
print('Deep-link and reply fixes released. Backup:', backup, flush=True)
