"""Remove retired portfolio templates and use the current Agent page on rebuild."""
import ast
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile

source = Path(sys.argv[1]).resolve(strict=True)
expected = Path(r'C:\Users\陈卫健\.codex\visualizations\2026\10\04\01a10574-58ba-7a81-a124-a5f0a88277f2\portfolio').resolve()
assert source == expected
current = Path(__file__).resolve().parent
markers = ('让服务有上下文', 'class="milestone-row"')
home = (current / 'index.html').read_text(encoding='utf-8')
game = (current / 'game.html').read_text(encoding='utf-8')
game_section = home[home.index('<section class="home-slide screen-slide game"'):home.index('<section class="home-slide screen-slide internship"')]
items = re.findall(r'<h3>(.*?)</h3><p>(.*?)</p>', game_section)
assert len(items) == 6 and 'id="architecture"' in game

template = source / 'internship.py'
s = template.read_text(encoding='utf-8')
begin = s.index("        ('game',")
end = s.index("        ('internship',", begin)
s = s[:begin] + "        ('game','AI APPLICATION / 个人项目','面向客服场景，<br>连接<em>知识、工具与服务。</em>','游戏客服 Agent','围绕游戏客服的问答、账号查询和工单处理，构建结合知识检索、工具调用与人工协作的 Agent，探索 AI 在具体服务流程中的应用。','/projects/game-support/','查看游戏客服 Agent'," + repr(items) + ", '面向真实服务场景的 AI 实践','从业务执行到安全、权限、回答质量与并发，探索 Agent 落地需要面对的六个方面。'),\n" + s[end:]
s = re.sub(r'^        timeline = .*\n', '', s, flags=re.MULTILINE)
s = s.replace('{editorial(items)}{timeline}', '{editorial(items)}')
assert all(marker not in s for marker in markers)
compile(s, str(template), 'exec')
template.write_text(s, encoding='utf-8')

builder = source / 'build.py'
s = builder.read_text(encoding='utf-8')
lines = s.splitlines(keepends=True)
changes = []
for node in ast.parse(s).body:
    if isinstance(node, ast.Assign) and isinstance(node.value, ast.JoinedStr):
        name = node.targets[0].id if isinstance(node.targets[0], ast.Name) else ''
        if name == 'home':
            changes.append((node.lineno - 1, node.end_lineno, 'home = f\'<div class="shell">{header(True)}<main id="main">\'\n'))
        elif name == 'game':
            changes.append((node.lineno - 1, node.end_lineno, ''))
for start, end, replacement in sorted(changes, reverse=True):
    lines[start:end] = [replacement]
s = ''.join(lines)
s = re.sub(r'^game = game\.replace.*\n', '', s, flags=re.MULTILINE)
s = s.replace("('game.html','游戏客服 Agent',game),", '')
s += "\n# The Agent case has one maintained source, shared with the live deployment.\n(OUT / 'game.html').write_bytes((Path(__file__).resolve().parent / 'pages' / 'game.html').read_bytes())\n"
assert '让服务有上下文' not in s
compile(s, str(builder), 'exec')
builder.write_text(s, encoding='utf-8')

(source / 'pages').mkdir(exist_ok=True)
game = game.replace('01 / GAME SUPPORT AGENT', '02 / GAME SUPPORT AGENT')
(source / 'pages' / 'game.html').write_text(game, encoding='utf-8')
for name in ('agent.css', 'controls.css', 'motion-fix.css', 'entrance.js'):
    shutil.copyfile(current / name, source / 'public' / 'portfolio-assets' / name)
shutil.copyfile(current.parents[1] / 'player-chat' / 'src' / 'motion.js', source / 'public' / 'portfolio-assets' / 'motion-core.js')
subprocess.run([sys.executable, 'build.py'], cwd=source, check=True)
rebuilt = (source / 'public' / 'index.html').read_text(encoding='utf-8')
assert rebuilt.count('<article>') == 12 and all(marker not in rebuilt for marker in markers)
assert (source / 'public' / 'game.html').read_bytes() == (source / 'pages' / 'game.html').read_bytes()
shutil.copyfile(source / 'public' / 'index.html', current / 'index.html')
shutil.copyfile(source / 'public' / 'game.html', current / 'game.html')

deleted = []
for path in source.rglob('*'):
    if not path.is_file() or 'node_modules' in path.parts or path.suffix not in ('.html', '.py'):
        continue
    if any(marker in path.read_text(encoding='utf-8', errors='replace') for marker in markers):
        assert path.resolve().is_relative_to(source)
        path.unlink()
        deleted.append(str(path.relative_to(source)))
for path in source.glob('portfolio*.tar.gz'):
    with tarfile.open(path, 'r:gz') as archive:
        obsolete = any(any(marker in archive.extractfile(member).read().decode('utf-8', errors='replace') for marker in markers) for member in archive if member.isfile() and member.name.endswith('.html'))
    if obsolete:
        assert path.resolve().is_relative_to(source)
        path.unlink()
        deleted.append(path.name)
print('Rebuild verified: six points, current detail, internship first.')
print('Deleted retired files:', deleted)
