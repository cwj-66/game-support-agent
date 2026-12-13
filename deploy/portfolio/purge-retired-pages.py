"""Replace live pages, then permanently delete identified retired page copies."""
from pathlib import Path
import re
import tarfile

root = Path('/opt/chenwj-portfolio/public').resolve()
source = Path(__file__).resolve().parent
markers = ('让服务有上下文', 'class="milestone-row"')
home = (source / 'index.html').read_text(encoding='utf-8')
game = (source / 'game.html').read_text(encoding='utf-8')
assert home.count('<article>') == 12 and all(m not in home + game for m in markers)
assert 'id="architecture"' in game and 'id="reliability"' in game
live = (root / 'index.html').read_text(encoding='utf-8')
pattern = r'<section class="home-slide screen-slide internship".*?</section></section>(?=<section class="home-slide|</div><button)'
assert re.search(pattern, home).group() == re.search(pattern, live).group(), 'Preserve current internship slide and order'
for name in ('index.html', 'game.html'):
    target = root / (name + '.current.tmp')
    target.write_bytes((source / name).read_bytes())
    target.chmod(0o644)
    target.replace(root / name)
    assert (root / name).read_bytes() == (source / name).read_bytes()
print('Live pages restored; internship slide unchanged.')

deleted = []
scan_roots = [Path('/opt/chenwj-portfolio'), Path('/opt/game-support-deploy'), Path('/root/portfolio-backups'), Path('/root/portfolio-stage')]
for base in scan_roots:
    if not base.exists():
        continue
    base = base.resolve()
    for path in base.rglob('*.html'):
        if path.is_symlink() or not path.is_file():
            continue
        if any(marker in path.read_text(encoding='utf-8', errors='replace') for marker in markers):
            assert path.resolve().is_relative_to(base)
            path.unlink()
            deleted.append(str(path))
for path in Path('/root').glob('portfolio*.tar.gz'):
    assert path.resolve().parent == Path('/root') and not path.is_symlink()
    with tarfile.open(path, 'r:gz') as archive:
        obsolete = any(any(marker in archive.extractfile(member).read().decode('utf-8', errors='replace') for marker in markers) for member in archive if member.isfile() and member.name.endswith('.html'))
    if obsolete:
        path.unlink()
        deleted.append(str(path))
for base in scan_roots:
    if base.exists():
        assert not any(any(m in path.read_text(encoding='utf-8', errors='replace') for m in markers) for path in base.rglob('*.html') if path.is_file())
print('Deleted:', *deleted, sep='\n')
print('Final scan: no retired HTML copies in portfolio/deployment/backups/staging.')
