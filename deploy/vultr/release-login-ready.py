"""Patch only the live PIN page and assets, retaining current preload links."""
from pathlib import Path
import importlib.util
import shutil
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
stamp = str(int(time.time()))
stage = root.parent / ('login-ready-stage-' + stamp)
backup = root.parent / ('before-login-ready-' + stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent / 'login-ready.tar.gz') as archive:
    for member in archive.getmembers():
        assert member.isfile() and (stage / member.name).resolve().is_relative_to(stage)
    archive.extractall(stage, filter='data')
sources = stage / 'deploy/portfolio'
spec = importlib.util.spec_from_file_location('login_ready', sources / 'login_ready.py')
patch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch)
page = Path('/opt/chenwj-portfolio/public/login.html')
asset = page.parent / 'portfolio-assets/login-four.js'
script = (sources / 'login-four.js').read_text(encoding='utf-8')
original = page.read_text(encoding='utf-8')
updated = patch.patch_login(original, script)
assert updated.count('data-pin-bootstrap=') == 1
updates = [(p, root / p.relative_to(stage)) for p in stage.rglob('*') if p.is_file()]
updates += [(sources / 'login-four.js', asset)]
previous = {page: original.encode('utf-8')}
for source, target in updates:
    if target.exists():
        previous[target] = target.read_bytes()
for index, (target, contents) in enumerate(previous.items()):
    (backup / str(index)).write_bytes(contents)
(backup / 'paths.txt').write_text('\n'.join(str(p) for p in previous))
try:
    for source, target in updates:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o644)
    # Atomic swap avoids exposing a partial HTML document to visitors.
    temporary = page.with_suffix('.html.new')
    temporary.write_text(updated, encoding='utf-8')
    temporary.chmod(0o644)
    temporary.replace(page)
except Exception:
    for target, contents in previous.items():
        target.write_bytes(contents)
    raise
print('Immediate PIN handling released. Backup:', backup, flush=True)
