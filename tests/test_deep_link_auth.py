import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('deep_link_auth', ROOT / 'deploy/vultr/deep-link-auth.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_private_html_stays_protected_but_assets_never_redirect_to_login():
    original = '''server {
    location ^~ /api/ { proxy_pass http://127.0.0.1:15177; }
    # Preserve original Agent routes and upstream; no Agent service is started here.
    location ~ ^/(accounts|chat|tickets|admin|api|assets)(/|$) {
        auth_request /_portfolio_auth;
        error_page 401 = @portfolio_login;
        proxy_pass http://127.0.0.1:15177;
    }
    location @portfolio_login { return 303 /login?next=$uri; }
}'''
    config = module.patch_config(original)
    public = config.split('location ^~ /assets/ {')[1].split('}')[0]
    assert 'auth_request' not in public and 'error_page' not in public
    assert 'proxy_intercept_errors off' in public and 'nosniff' in public
    private = config.split('location ~ ^/(accounts|chat|tickets|admin)(/|$) {')[1].split('}')[0]
    assert 'auth_request /_portfolio_auth' in private and 'Cache-Control "no-store"' in private
    assert 'location ^~ /api/' in config
    assert 'location @portfolio_login { add_header Cache-Control "no-store"' in config


def test_missing_asset_is_404_and_document_html_is_not_cacheable():
    config = (ROOT / 'player-chat/nginx.conf').read_text(encoding='utf-8')
    assets = config.split('location ^~ /assets/ {')[1].split('}')[0]
    assert 'try_files $uri =404;' in assets and '/index.html' not in assets
    document = config.split('location = /index.html {')[1].split('}')[0]
    assert 'Cache-Control "no-store"' in document
