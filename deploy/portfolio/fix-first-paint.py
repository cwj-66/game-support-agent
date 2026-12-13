"""Inline initial portfolio styles with CSP hashes; simplify WeChat transitions."""
from pathlib import Path
import re
import sys

root = Path(sys.argv[1]).resolve(strict=True)
server = root / 'server.py'
public = root / 'public'
assets = public / 'portfolio-assets'
assert public.is_dir() and server.is_file()

main_styles = ('style.css', 'experience.css', 'motion.css', 'space.css', 'entrance.css')
styles = '\n'.join((assets / name).read_text(encoding='utf-8') for name in main_styles)
# Disable cross-document transition snapshots: first paint must not wait on them.
styles = re.sub(r'@view-transition\s*\{[^}]*\}', '@view-transition{navigation:none}', styles)
styles += '''
/* Show initial content immediately on phones; carousel state remains unchanged. */
@media(max-width:800px){.site-header,.login-header,.login-intro,.login-card,.title-reveal,.login-intro>p,.login-intro .eyebrow,.screen-slide,.screen-slide .hero>div:first-child,.case-section,.detail-hero{animation:none!important}}
'''
assert '</style' not in styles.lower()
inline = '<style data-first-paint="20261005">' + styles + '</style>'

s = server.read_text(encoding='utf-8')
if '\nimport re\n' not in s:
    s = s.replace('import hashlib\n', 'import hashlib\nimport re\n', 1)
if '\nimport base64\n' not in s:
    s = s.replace('import hashlib\n', 'import hashlib\nimport base64\n', 1)
old = '        self.send_header(\'Content-Security-Policy\', "default-src \'none\'; style-src \'self\'; script-src \'self\'; img-src \'self\' data:; connect-src \'self\'; font-src \'self\'; base-uri \'none\'; form-action \'self\'; frame-ancestors \'none\'")'
new = '''        style_sources = "'self'"
        if content_type.startswith('text/html'):
            for inline_style in re.findall(rb'<style\\b[^>]*>(.*?)</style>', body, re.DOTALL | re.IGNORECASE):
                digest = base64.b64encode(hashlib.sha256(inline_style).digest()).decode('ascii')
                style_sources += " 'sha256-" + digest + "'"
        self.send_header('Content-Security-Policy', "default-src 'none'; style-src " + style_sources + "; script-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")'''
if 'style_sources =' not in s:
    assert old in s, 'Unexpected server CSP; stop without changing files'
    s = s.replace(old, new, 1)
compile(s, str(server), 'exec')

pages = {}
for page in public.glob('*.html'):
    text = page.read_text(encoding='utf-8')
    pattern = r'<link\b[^>]*href=["\']/portfolio-assets/(?:' + '|'.join(re.escape(name) for name in main_styles) + r')(?:\?[^"\']*)?["\'][^>]*>'
    if re.search(pattern, text):
        text, count = re.subn(pattern, '', text)
        assert count >= 1 and '</head>' in text
        text = text.replace('</head>', inline + '</head>', 1)
        pages[page] = text

js_path = assets / 'app.js'
js = js_path.read_text(encoding='utf-8')
if 'nativeTransitionsAllowed' not in js:
    js = "const nativeTransitionsAllowed = !/MicroMessenger/i.test(navigator.userAgent);\n" + js
    js = js.replace('if (document.startViewTransition)', 'if (nativeTransitionsAllowed && document.startViewTransition)')
    js = js.replace('&& document.startViewTransition)', '&& nativeTransitionsAllowed && document.startViewTransition)')
    js = js.replace('nativeTransitionsAllowed && nativeTransitionsAllowed', 'nativeTransitionsAllowed')

server.write_text(s, encoding='utf-8')
js_path.write_text(js, encoding='utf-8')
for page, text in pages.items():
    stage = page.with_suffix('.first-paint.tmp')
    stage.write_text(text, encoding='utf-8')
    stage.chmod(0o644)
    stage.replace(page)
print('Inline initial styles:', ', '.join(p.name for p in pages))
print('CSP uses exact style hashes; WeChat native transitions disabled.')
