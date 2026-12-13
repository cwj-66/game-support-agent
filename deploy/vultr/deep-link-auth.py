"""Separate public build assets from private documents; private HTML is never cached."""
import re


def patch_config(original: str) -> str:
    marker = '    # Preserve original Agent routes'
    assets = '''    # Build assets contain no player data and must never redirect to login HTML.
    location ^~ /assets/ {
        proxy_pass http://127.0.0.1:15177;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header Cookie "";
        proxy_intercept_errors off;
        proxy_cache off;
        add_header X-Content-Type-Options "nosniff" always;
    }

'''
    assert original.count(marker) == 1, 'Unexpected Nginx layout'
    assert 'location ^~ /assets/' not in original, 'Assets route already exists; inspect it before editing'
    result = original.replace(marker, assets + marker)
    result = result.replace('^/(accounts|chat|tickets|admin|api|assets)(/|$)', '^/(accounts|chat|tickets|admin)(/|$)')
    pattern = r'(location ~ \^/\(accounts\|chat\|tickets\|admin\)\(/\|\$\) \{)(.*?)(\n    \})'
    def private(match):
        body = match[2]
        assert 'auth_request /_portfolio_auth;' in body
        body += '\n        proxy_hide_header Cache-Control;\n        proxy_hide_header Expires;\n        add_header Cache-Control "no-store" always;'
        return match[1] + body + match[3]
    result, count = re.subn(pattern, private, result, flags=re.S)
    assert count == 1, 'Private documents route not found'
    result = result.replace('location @portfolio_login { return 303 /login?next=$uri; }',
                            'location @portfolio_login { add_header Cache-Control "no-store" always; return 303 /login?next=$uri; }')
    return result
