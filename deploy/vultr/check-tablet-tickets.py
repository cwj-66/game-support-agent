"""Run inside API container; exercise the public proxy without portfolio_session."""
import os
import time
import uuid
import sqlite3
import httpx
import jwt
from app.api.deps import issue_game_token
from app.core.config import get_settings
from app.services.visitor_quota import get_store

base = 'https://chenwj.click'
visitors = [uuid.uuid4().hex, uuid.uuid4().hex]
clients = []
try:
    r = httpx.get(base + '/api/v1/ticket/list', timeout=20)
    assert r.status_code == 401 and 'application/json' in r.headers['content-type'], (r.status_code, r.headers)
    print('PASS unauthenticated API returns JSON 401, no login redirect', flush=True)
    for vid in visitors:
        get_store().ensure(vid, 'release-smoke-test')
        cookie = jwt.encode({'sub':'demo-reviewer','aud':'game-support-demo','vid':vid,'exp':time.time()+600},
                            os.environ['DEMO_ACCESS_SECRET'], algorithm='HS256')
        token = issue_game_token('10003', get_settings())
        clients.append(httpx.Client(base_url=base, cookies={'gsa_demo_access':cookie},
                                    headers={'Authorization':'Bearer '+token, 'Origin':base}, timeout=110))
    a, b = clients
    for client in clients:
        r = client.get('/api/v1/ticket/list')
        assert r.status_code == 200, (r.status_code, r.text[:250])
        assert r.json()['total'] == 2, r.text
    print('PASS authenticated ticket lists through public HTTPS without portal session', flush=True)
    session = '10003_' + uuid.uuid4().hex
    r = a.post('/api/v1/chat/send', json={'session_id':session,'client_request_id':uuid.uuid4().hex,
                'message':'我的充值未到账，请帮我创建工单处理。'})
    assert r.status_code == 200, (r.status_code, r.text[:300])
    reply = r.json()
    print('LIVE CHAT:', reply['response'], 'offer:', bool(reply.get('ticket_offer')), flush=True)
    if '加急' not in reply['response'] and not reply.get('ticket_offer'):
        r = a.post('/api/v1/chat/send', json={'session_id':session,'client_request_id':uuid.uuid4().hex,
                   'message':'好的，请处理这个充值问题，创建工单。'})
        assert r.status_code == 200, (r.status_code,r.text[:300])
        reply = r.json()
        print('LIVE FOLLOW-UP:',reply['response'],'offer:',bool(reply.get('ticket_offer')),flush=True)
    assert not reply.get('ticket_offer') and '加急' in reply['response'], reply
    ra, rb = a.get('/api/v1/ticket/list').json(), b.get('/api/v1/ticket/list').json()
    assert ra['total'] == rb['total'] == 2
    assert any(t['followup_count'] > 0 and t['priority']=='P0' for t in ra['tickets'])
    assert all(t['followup_count'] == 0 for t in rb['tickets'])
    print('PASS live model flow reuses recharge ticket before buttons, expedites only own copy',flush=True)
    body = {'title':'发布验证副本闪退','description':'测试副本加载完成后立即闪退'}
    key = uuid.uuid4().hex
    ra = a.post('/api/v1/ticket/create',json=body,headers={'Idempotency-Key':key})
    rb = b.post('/api/v1/ticket/create',json=body,headers={'Idempotency-Key':key})
    assert ra.status_code == rb.status_code == 200, (ra.status_code, rb.status_code)
    tid = ra.json()['ticket_id']
    assert tid != rb.json()['ticket_id']
    assert b.get('/api/v1/ticket/'+tid).status_code == 404
    assert a.get('/api/v1/ticket/'+tid).status_code == 200
    assert a.post('/api/v1/ticket/create',json=body).json()['ticket_id'] == tid
    assert a.get('/api/v1/ticket/list').json()['total'] == 3
    print('PASS create, deduplicate, persistence and visitor isolation through public API',flush=True)
finally:
    for client in clients:
        client.close()
    path = os.getenv('DEMO_TICKET_DB_PATH','data/demo-tickets.sqlite3')
    if os.path.exists(path):
        with sqlite3.connect(path) as db:
            for vid in visitors:
                db.execute('DELETE FROM demo_tickets WHERE visitor=?',(vid,))
                db.execute('DELETE FROM ticket_visitors WHERE visitor=?',(vid,))
    with get_store().connect() as db:
        for vid in visitors:
            db.execute('DELETE FROM turns WHERE visitor=?',(vid,))
            db.execute('DELETE FROM visitors WHERE id=?',(vid,))
    print('Synthetic visitor fixtures cleaned',flush=True)
