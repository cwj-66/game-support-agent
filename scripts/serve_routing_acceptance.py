"""Loopback-only acceptance fixture using the real ticket API/store and saved five-model results."""
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import uvicorn
from fastapi import FastAPI
from app.api.v1.ticket import router
from app.api.deps import require_reviewer_token
from app.services.demo_tickets import DemoTicketStore, ticket_visitor


def main():
    with tempfile.TemporaryDirectory(prefix='routing-ui-acceptance-') as folder:
        os.environ['DEMO_TICKET_DB_PATH'] = str(Path(folder) / 'tickets.sqlite3')
        records = json.loads(Path('eval/results/ticket_routing_live_5.json').read_text(encoding='utf-8'))['cases']
        store = DemoTicketStore('local-ui-acceptance')
        for index, record in enumerate(records):
            ticket = store.create(str(90000+index), record['title'], record['description'])
            store.update(ticket.ticket_id, routing=record['actual_routing'])
        app = FastAPI()
        app.include_router(router, prefix='/api/v1')
        app.dependency_overrides[require_reviewer_token] = lambda: 'local-acceptance-reviewer'

        @app.middleware('http')
        async def fixture_scope(request, call_next):
            token = ticket_visitor.set('local-ui-acceptance')
            try:
                return await call_next(request)
            finally:
                ticket_visitor.reset(token)

        @app.get('/api/v1/access/status')
        async def access():
            return {'authenticated': True, 'portal_managed': False}

        @app.get('/api/v1/demo/players')
        async def players():
            return []

        uvicorn.run(app, host='127.0.0.1', port=8099, log_level='warning')


if __name__ == '__main__':
    main()
