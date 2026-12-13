"""Correct the dates embedded in the two renamed demo fixtures, preserving edits."""
import json, os, sqlite3, time
from pathlib import Path
from app.core.mysql_db import get_mysql_conn
mapping={'TK-20260410-2001':'TK-20261001-2001','TK-20260520-3001':'TK-20261003-3001'}
stamp=str(int(time.time()))
base=Path('/app/data')
path=Path(os.getenv('DEMO_TICKET_DB_PATH','data/demo-tickets.sqlite3'))
if path.exists():
    with sqlite3.connect(path) as db, sqlite3.connect(base/('before-ticket-id-fix-'+stamp+'.sqlite3')) as backup:db.backup(backup)
with get_mysql_conn() as conn:
    with conn.cursor() as cur:
        cur.execute('SELECT * FROM support_tickets WHERE ticket_id IN (%s,%s)',tuple(mapping))
        rows=cur.fetchall()
        out=base/('before-ticket-id-fix-'+stamp+'.json');out.write_text(json.dumps(rows,default=str,ensure_ascii=False));out.chmod(0o600)
        for old,new in mapping.items():
            cur.execute("UPDATE support_tickets SET ticket_id=%s WHERE ticket_id=%s AND DATE_FORMAT(created_at,'%%Y%%m%%d')=%s",(new,old,new.split('-')[1]))
print('Demo fixture IDs corrected; SQLite visitor copies migrate transactionally on next access.')
