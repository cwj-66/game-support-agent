"""Verify the deployed portfolio pages and their public assets."""
from pathlib import Path
import re
import urllib.request

root = Path('/opt/chenwj-portfolio/public')
home = (root / 'index.html').read_text(encoding='utf-8')
game_slide = re.search(r'<section class="home-slide screen-slide game".*?</section></section>(?=<section class="home-slide|</div><button)', home).group()
assert game_slide.count('<article>') == 6 and 'milestone-row' not in home
css = (root / 'portfolio-assets/space.css').read_text(encoding='utf-8')
assert re.search(r'\.editorial-grid\{[^}]*grid-template-columns:repeat\(3,', css)
game = (root / 'game.html').read_text(encoding='utf-8')
assert 'id="architecture"' in game and 'id="reliability"' in game
assert '演示暂未启动' not in game
print('Six articles, three columns, restored detail: OK')
assets = set(re.findall(r'(?:href|src)="(/portfolio-assets/[^"]+)"', home + game))
for asset in sorted(assets):
    with urllib.request.urlopen('https://chenwj.click' + asset, timeout=10) as response:
        assert response.status == 200
        print(asset, response.status)
with urllib.request.urlopen('http://127.0.0.1:15177/api/v1/access/status', timeout=10) as response:
    assert response.status == 200
    print('Demo service:', response.status)
