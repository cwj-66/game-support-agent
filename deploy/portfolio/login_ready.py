"""Keep critical PIN handling in the document, independent of deferred assets."""
import re


def patch_login(text, script):
    assert 'id="visitor-login-form"' in text
    assert '</script' not in script.lower()
    text = re.sub(r'<script\b[^>]*src="/portfolio-assets/login-four\.js[^" ]*"[^>]*>\s*</script>', '', text)
    text = re.sub(r'<script\b[^>]*data-pin-bootstrap[^>]*>.*?</script>', '', text, flags=re.S)
    text = re.sub(r'(<form\b[^>]*id="visitor-login-form")([^>]*>)',
                  lambda m: m[1] + re.sub(r'\snovalidate', '', m[2])[:-1] + ' novalidate>', text)
    text = re.sub(r'(<fieldset\b[^>]*class="pin-fields")([^>]*>)',
                  lambda m: m[1] + re.sub(r'\sdisabled', '', m[2])[:-1] + ' disabled>', text)
    text = re.sub(r'<button\b[^>]*type="submit"[^>]*>.*?</button>',
                  '<button type="submit" class="button" disabled>正在准备登录…</button>', text, count=1, flags=re.S)
    # Run immediately after the fields are parsed, before unrelated deferred scripts.
    return text.replace('</form>', '</form><script data-pin-bootstrap="20261006">\n' + script + '\n</script>', 1)
