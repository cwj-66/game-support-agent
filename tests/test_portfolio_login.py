import hashlib
import base64
import importlib.util
import sys
import threading
from pathlib import Path
import requests
from app.services import visitor_store

def test_portfolio_login_cookie_and_permanent_lock(tmp_path,monkeypatch):
    monkeypatch.setenv('DEMO_VISITOR_DB_PATH',str(tmp_path/'visitors.db'))
    monkeypatch.setenv('PORTFOLIO_PASSWORD_SALT',b'test-salt'.hex())
    monkeypatch.setenv('PORTFOLIO_PASSWORD_HASH',hashlib.pbkdf2_hmac('sha256',b'1234',b'test-salt',210000).hex())
    monkeypatch.setenv('DEMO_ACCESS_SECRET','test-only-signing-key')
    monkeypatch.setenv('PORTFOLIO_SECURE_COOKIE','0')
    monkeypatch.setitem(sys.modules,'visitor_store',visitor_store)
    path=Path(__file__).resolve().parents[1]/'deploy/portfolio/server.py'
    spec=importlib.util.spec_from_file_location('test_portal',path)
    portal=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(portal)
    server=portal.ThreadingHTTPServer(('127.0.0.1',0),portal.Handler)
    worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
    base='http://127.0.0.1:'+str(server.server_port)
    headers={'Origin':base,'X-Portfolio-Request':'1','X-Real-IP':'test-ip'}
    try:
        client=requests.Session()
        script=b"\r\nwindow.pinReady = true;\r\n"
        public=tmp_path/'public'
        public.mkdir()
        (public/'login.html').write_bytes(b'<form></form><script data-pin-bootstrap="20261006">'+script+b'</script><script>window.unmarked = true;</script>')
        monkeypatch.setattr(portal,'ROOT',public)
        login=client.get(base+'/login')
        digest=base64.b64encode(hashlib.sha256(script.replace(b'\r\n',b'\n')).digest()).decode('ascii')
        policy=login.headers['Content-Security-Policy']
        assert "script-src 'self' 'sha256-"+digest+"'" in policy
        assert policy.count("'sha256-")==1
        assert 'unsafe-inline' not in policy
        redirect = client.get(base+'/chat', allow_redirects=False)
        assert redirect.status_code == 303
        assert redirect.headers['Location'] == '/login?next=%2Fchat'
        assert client.post(base+'/auth/login',json={'password':'1234'},headers=headers).status_code==200
        assert client.get(base+'/auth/check').status_code==204
        assert client.get(base+'/login?next=%2Fchat',allow_redirects=False).headers['Location']=='/chat'
        assert client.get(base+'/login?next=%2F%2Fevil.example',allow_redirects=False).headers['Location']=='/'
        ident=visitor_store.verify_visitor(client.cookies.get(visitor_store.VISITOR_COOKIE),'test-only-signing-key')
        assert ident
        token = client.cookies.get('portfolio_session')
        with portal.VISITORS.connect() as db:
            row = db.execute('SELECT token_hash FROM portfolio_sessions').fetchone()
            assert row['token_hash'] == hashlib.sha256(token.encode()).hexdigest()
        # Reinitializing the service must preserve the active browser session.
        spec.loader.exec_module(portal)
        assert client.get(base+'/auth/check').status_code==204
        other=requests.Session()
        other.cookies.set('portfolio_session',token)
        assert other.get(base+'/auth/check').status_code==401
        client.post(base+'/auth/logout',headers=headers)
        assert client.get(base+'/auth/check').status_code==401
        client.cookies.set('portfolio_session',token)
        assert client.get(base+'/auth/check').status_code==401
        assert client.post(base+'/auth/login',json={'password':'1234'},headers=headers).status_code==200
        with portal.VISITORS.connect() as db:
            db.execute('UPDATE portfolio_sessions SET expires=0')
        assert client.get(base+'/auth/check').status_code==401
        client.post(base+'/auth/logout',headers=headers)
        assert client.cookies.get(visitor_store.VISITOR_COOKIE)
        headers['X-Real-IP']='other-test-ip'
        for _ in range(4):
            assert client.post(base+'/auth/login',json={'password':'0000'},headers=headers).status_code==401
        assert client.post(base+'/auth/login',json={'password':'0000'},headers=headers).status_code==403
        assert client.post(base+'/auth/login',json={'password':'1234'},headers=headers).status_code==403
        assert portal.VISITORS.state(ident)['blocked']==1
        assert client.get(base+'/auth/check').status_code==401
    finally:
        server.shutdown();server.server_close();worker.join()
