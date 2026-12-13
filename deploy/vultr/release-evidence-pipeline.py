"""Deploy the unified evidence pipeline; preserve dependency versions and rollback image."""
from pathlib import Path
import json
import shutil
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
stamp = str(int(time.time()))
stage = root.parent / ('evidence-stage-' + stamp)
backup = root.parent / ('before-evidence-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent / 'evidence-pipeline.tar.gz') as archive:
    for member in archive.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    archive.extractall(stage, filter='data')
updates = [(p, root / p.relative_to(stage)) for p in stage.rglob('*') if p.is_file()]
previous = {}
for i, (_, target) in enumerate(updates):
    if target.exists():
        saved = backup / str(i)
        shutil.copy2(target, saved)
        previous[str(target)] = str(saved)
    else:
        previous[str(target)] = None
container = 'game-support-server-agent-api-1'
image = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}}', container], text=True).strip()
tag = subprocess.check_output(['docker', 'inspect', '-f', '{{.Config.Image}}', container], text=True).strip()
rollback = 'evidence-rollback-agent:' + stamp
subprocess.run(['docker', 'tag', image, rollback], check=True)
(backup / 'manifest.json').write_text(json.dumps({'files': previous, 'image': image, 'tag': tag}))
try:
    for source, target in updates:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o644)
    # Reuse exactly the running image's installed dependencies. No floating base upgrade.
    dockerfile = stage / 'Dockerfile.evidence'
    dockerfile.write_text('FROM ' + rollback + '\n' + ''.join(
        f'COPY {source.relative_to(stage).as_posix()} /app/{source.relative_to(stage).as_posix()}\n'
        for source, _ in updates))
    subprocess.run(['docker', 'build', '-f', str(dockerfile), '-t', tag, str(stage)], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'agent-api'], cwd=root, check=True)
except Exception:
    for target, saved in previous.items():
        if saved:
            shutil.copy2(saved, target)
        elif Path(target).exists():
            Path(target).unlink()
    subprocess.run(['docker', 'tag', image, tag], check=True)
    subprocess.run(['docker', 'compose', 'up', '-d', '--no-deps', '--wait', 'agent-api'], cwd=root, check=True)
    raise
print('Evidence pipeline released. Backup:', backup, flush=True)
