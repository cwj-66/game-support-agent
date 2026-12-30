"""Persistent, visitor-owned demo tickets, seeded from immutable demo fixtures.

Transactions serialize check/create and follow-up changes across API workers.
The context comes only from the verified access cookie, never from model input.
"""
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
import json
import os
from pathlib import Path
import sqlite3
import uuid
from threading import Lock

from app.models.ticket import Ticket, TicketStats
from app.services.ticket_matching import same_issue

ticket_visitor: ContextVar[str | None] = ContextVar('ticket_visitor', default=None)
_journal_init_lock = Lock()
LEGACY_TICKET_IDS = {'TK-20260410-2001': 'TK-20261001-2001',
                     'TK-20260520-3001': 'TK-20261003-3001'}


def current_store():
    visitor = ticket_visitor.get()
    return DemoTicketStore(visitor) if visitor else None


class DemoTicketStore:
    def __init__(self, visitor: str):
        self.visitor = visitor
        self.path = Path(os.getenv('DEMO_TICKET_DB_PATH', 'data/demo-tickets.sqlite3'))

    @contextmanager
    def transaction(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, timeout=15)
        try:
            # Concurrent first connections must not race to change the database journal mode.
            with _journal_init_lock:
                if conn.execute('PRAGMA journal_mode').fetchone()[0].lower() != 'wal':
                    conn.execute('PRAGMA journal_mode=WAL').fetchone()
            conn.execute('CREATE TABLE IF NOT EXISTS demo_tickets (visitor TEXT, id TEXT, player TEXT, payload TEXT, PRIMARY KEY(visitor,id))')
            conn.execute('CREATE TABLE IF NOT EXISTS ticket_visitors (visitor TEXT PRIMARY KEY)')
            conn.execute('CREATE TABLE IF NOT EXISTS ticket_requests (visitor TEXT, request_key TEXT, id TEXT, reused INTEGER, PRIMARY KEY(visitor,request_key))')
            conn.execute('BEGIN IMMEDIATE')
            if not conn.execute('SELECT 1 FROM ticket_visitors WHERE visitor=?', (self.visitor,)).fetchone():
                seeds = json.loads(Path(__file__).with_name('demo_ticket_seeds.json').read_text(encoding='utf-8'))
                for seed in seeds:
                    self.save(conn, Ticket(**seed))
                conn.execute('INSERT INTO ticket_visitors VALUES (?)', (self.visitor,))
            for old, new in LEGACY_TICKET_IDS.items():
                row = conn.execute('SELECT payload FROM demo_tickets WHERE visitor=? AND id=?', (self.visitor, old)).fetchone()
                if row:
                    payload = json.loads(row[0])
                    # Rename only the fixtures whose dates were moved; retain all visitor edits.
                    if str(payload.get('created_at', '')).replace('-', '')[:8] == new.split('-')[1]:
                        payload['ticket_id'] = new
                        conn.execute('UPDATE demo_tickets SET id=?,payload=? WHERE visitor=? AND id=?',
                                     (new, json.dumps(payload, ensure_ascii=False), self.visitor, old))
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

    def save(self, conn, ticket):
        payload = ticket.model_dump(exclude={'reused'})
        conn.execute('INSERT OR REPLACE INTO demo_tickets VALUES (?,?,?,?)',
                     (self.visitor, ticket.ticket_id, ticket.player_uid, json.dumps(payload, ensure_ascii=False)))

    def rows(self, conn, player_uid=None):
        sql = 'SELECT payload FROM demo_tickets WHERE visitor=?'
        args = [self.visitor]
        if player_uid:
            sql += ' AND player=?'
            args.append(player_uid)
        return [Ticket(**json.loads(row[0])) for row in conn.execute(sql, args)]

    def list(self, status=None, player_uid=None, page=1, page_size=20, queue=None):
        with self.transaction() as conn:
            rows = self.rows(conn, player_uid)
        rows = sorted((t for t in rows if not status or t.status == status), key=lambda t: (t.created_at, t.ticket_id), reverse=True)
        if queue == 'unassigned':
            rows = [t for t in rows if t.status != 'resolved'
                    and (not t.routing or t.routing.get('status') != 'assigned')]
        elif queue:
            rows = [t for t in rows if t.routing and t.routing.get('status') == 'assigned' and t.routing.get('category') == queue]
        return rows[(page-1)*page_size:page*page_size], len(rows)

    def get(self, ticket_id):
        original_id = ticket_id
        ticket_id = LEGACY_TICKET_IDS.get(ticket_id, ticket_id)
        with self.transaction() as conn:
            row = conn.execute('SELECT payload FROM demo_tickets WHERE visitor=? AND id=?', (self.visitor, ticket_id)).fetchone()
            if not row and original_id != ticket_id:
                row = conn.execute('SELECT payload FROM demo_tickets WHERE visitor=? AND id=?', (self.visitor, original_id)).fetchone()
            return Ticket(**json.loads(row[0])) if row else None

    def follow_up(self, conn, ticket):
        ticket.priority = 'P0'
        ticket.followup_count += 1
        ticket.expedited_at = datetime.now().isoformat()
        self.save(conn, ticket)
        return ticket.model_copy(update={'reused': True})

    def existing(self, player_uid, category, description):
        with self.transaction() as conn:
            for ticket in self.rows(conn, player_uid):
                if same_issue(ticket, category, description):
                    return self.follow_up(conn, ticket)
        return None

    def create(self, player_uid, title, description, priority='P2', session_id=None, category=None, request_key=None):
        with self.transaction() as conn:
            if request_key:
                row = conn.execute('SELECT payload,reused FROM ticket_requests JOIN demo_tickets USING(visitor,id) '
                                   'WHERE visitor=? AND request_key=? AND player=?',
                                   (self.visitor, request_key, player_uid)).fetchone()
                if row:
                    return Ticket(**json.loads(row[0]), reused=bool(row[1]))
            for ticket in self.rows(conn, player_uid):
                if same_issue(ticket, category, description):
                    ticket = self.follow_up(conn, ticket)
                    break
            else:
                ticket = Ticket(ticket_id='TK-' + datetime.now().strftime('%Y%m%d') + '-' + uuid.uuid4().hex[:12],
                                player_uid=player_uid, title=title, description=description, priority=priority,
                                session_id=session_id, category=category, status='processing')
                self.save(conn, ticket)
            if request_key:
                conn.execute('INSERT INTO ticket_requests VALUES (?,?,?,?)',
                             (self.visitor, request_key, ticket.ticket_id, ticket.reused))
            return ticket

    def update(self, ticket_id, expected_status=None, expected_reply=None, expected_routing=None, **fields):
        original_id = ticket_id
        ticket_id = LEGACY_TICKET_IDS.get(ticket_id, ticket_id)
        with self.transaction() as conn:
            row = conn.execute('SELECT payload FROM demo_tickets WHERE visitor=? AND id=?', (self.visitor, ticket_id)).fetchone()
            if not row and original_id != ticket_id:
                row = conn.execute('SELECT payload FROM demo_tickets WHERE visitor=? AND id=?', (self.visitor, original_id)).fetchone()
            if not row:
                return None
            ticket = Ticket(**json.loads(row[0]))
            if 'routing' in fields and (ticket.status == 'resolved' or ticket.routing != expected_routing):
                return None
            if expected_status is not None and (ticket.status, ticket.agent_reply) != (expected_status, expected_reply):
                return None
            data = {key: value for key, value in fields.items() if value is not None}
            if 'status' in data and data['status'] != ticket.status:
                data['resolved_at'] = datetime.now().isoformat() if data['status'] == 'resolved' else None
            ticket = Ticket(**{**ticket.model_dump(), **data})
            self.save(conn, ticket)
            return ticket

    def stats(self):
        with self.transaction() as conn:
            rows = self.rows(conn)
        count = lambda status: sum(t.status == status for t in rows)
        return TicketStats(total=len(rows), pending=count('pending'), processing=count('processing'),
                           resolved=count('resolved'), escalated=count('escalated'),
                           auto_resolved=sum(t.status == 'resolved' and not t.human_reviewed for t in rows),
                           human_reviewed=sum(t.human_reviewed for t in rows),
                           by_category={c: sum(t.category == c for t in rows) for c in {t.category for t in rows} if c},
                           by_priority={p: sum(t.priority == p for t in rows) for p in {t.priority for t in rows}})
