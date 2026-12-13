"""Date-only update of unfinished demo tickets, preserving IDs and visitor changes."""
from pathlib import Path
import json
import os
import sqlite3
import time
from app.core.mysql_db import get_mysql_conn

players = ('10001','10002','10003','10004','10005')
seed_dates = {'TK-20260410-2001':'2026-10-01 19:00:00',
              'TK-20260520-3001':'2026-10-03 15:00:00',
              'TK-DEMO-10004':'2026-10-04 10:00:00'}
stamp = str(int(time.time()))
directory = Path('/app/data')
directory.mkdir(parents=True,exist_ok=True)

def october_date(ticket_id, created):
    if ticket_id in seed_dates:
        return seed_dates[ticket_id]
    text = str(created)
    if text.startswith('2026-10-'):
        return text
    return '2026-10-01' + text[10:] if len(text) >= 10 else '2026-10-01 10:00:00'

path = Path(os.getenv('DEMO_TICKET_DB_PATH','data/demo-tickets.sqlite3'))
changed = 0
if path.exists():
    with sqlite3.connect(path,timeout=15) as db:
        with sqlite3.connect(directory / ('before-october-tickets-'+stamp+'.sqlite3')) as backup:
            db.backup(backup)
        db.execute('BEGIN IMMEDIATE')
        rows = db.execute('SELECT visitor,id,payload FROM demo_tickets WHERE player IN (?,?,?,?,?)',players).fetchall()
        for visitor,tid,payload in rows:
            ticket = json.loads(payload)
            if ticket.get('status') == 'resolved':
                continue
            updated = october_date(tid,ticket.get('created_at',''))
            if updated != ticket.get('created_at'):
                ticket['created_at'] = updated
                db.execute('UPDATE demo_tickets SET payload=? WHERE visitor=? AND id=?',
                           (json.dumps(ticket,ensure_ascii=False),visitor,tid))
                changed += 1
    print('Updated unfinished visitor demo ticket dates:',changed,flush=True)

with get_mysql_conn() as conn:
    with conn.cursor() as cursor:
        cursor.execute("SELECT ticket_id,created_at FROM support_tickets WHERE player_uid IN (%s,%s,%s,%s,%s) AND status <> 'resolved' FOR UPDATE",players)
        rows = cursor.fetchall()
        backup = directory / ('before-october-mysql-dates-'+stamp+'.json')
        backup.write_text(json.dumps(rows,default=str,ensure_ascii=False,indent=2))
        backup.chmod(0o600)
        changed = 0
        for row in rows:
            date = october_date(row['ticket_id'],row['created_at'])
            if date != str(row['created_at']):
                cursor.execute('UPDATE support_tickets SET created_at=%s WHERE ticket_id=%s',(date,row['ticket_id']))
                changed += 1
print('Updated unfinished shared demo ticket dates:',changed,flush=True)
