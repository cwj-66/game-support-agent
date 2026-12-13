"""Apply reviewed file-only release without replacing environment or shared data."""
from pathlib import Path
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
stamp = str(int(time.time()))
archive = Path('/opt/game-support-deploy/tablet-ticket-release.tar.gz')
with tarfile.open(archive) as bundle:
    members = bundle.getmembers()
    for member in members:
        target = (root / member.name).resolve()
        assert target.is_relative_to(root) and member.isfile(), member.name
    with tarfile.open(root.parent / ('before-tablet-tickets-' + stamp + '.tar.gz'), 'w:gz') as backup:
        for member in members:
            target = root / member.name
            if target.exists():
                backup.add(target, arcname=member.name)
    bundle.extractall(root, filter='data')
for service in ('agent-api', 'player-chat'):
    container = 'game-support-server-' + service + '-1'
    image = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}}', container], text=True).strip()
    subprocess.run(['docker', 'tag', image, 'game-support-rollback-' + service + ':' + stamp], check=True)
subprocess.run(['docker', 'compose', 'build', 'agent-api', 'player-chat'], cwd=root, check=True)
subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', 'agent-api', 'player-chat'], cwd=root, check=True)
subprocess.run(['python3', str(root / 'deploy/vultr/fix-api-auth.py')], check=True)
print('Release complete; rollback backup:', stamp)
