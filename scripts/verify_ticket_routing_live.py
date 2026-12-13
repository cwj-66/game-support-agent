"""Exactly five real classification requests via persisted isolated demo tickets.

Run explicitly in the deployed project environment. Does not change shared demo/player records.
"""
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.repositories.database import create_ticket, get_ticket, list_tickets
from app.services.demo_tickets import ticket_visitor
from app.services import ticket_routing

CASES = [
    ('支付订单核查', '充值已扣款但创世结晶未到账，请核实这笔订单。', 'payment'),
    ('处罚复核申请', '账号被封禁，我认为反作弊误判，申请复核处罚。', 'ban_appeal'),
    ('账号安全求助', '账号被盗，密码和绑定邮箱都被改了，无法找回。', 'account_security'),
    ('客户端闪退反馈', '更新后进入副本立刻闪退，重启手机仍可复现。', 'technical'),
    ('活动规则咨询', '请问限时活动奖励在哪里领取，需要完成什么参与条件？', 'gameplay'),
]

def main():
    output = Path(sys.argv[1] if len(sys.argv) > 1 else 'eval/results/ticket_routing_live_5.json')
    if output.exists():
        raise SystemExit('Existing verification artifact retained; refusing accidental duplicate paid calls.')
    output.parent.mkdir(parents=True, exist_ok=True)
    records = []
    with tempfile.TemporaryDirectory(prefix='ticket-routing-verify-') as folder:
        old_path = os.environ.get('DEMO_TICKET_DB_PATH')
        os.environ['DEMO_TICKET_DB_PATH'] = str(Path(folder) / 'tickets.sqlite3')
        token = ticket_visitor.set('isolated-five-case-validation')
        original = ticket_routing._call_classifier
        calls = 0
        def counted(ticket):
            nonlocal calls
            calls += 1
            if calls > 5:
                raise AssertionError('Model call budget exceeded')
            return original(ticket)
        try:
            with patch.object(ticket_routing, '_call_classifier', side_effect=counted):
                for index, (title, description, expected) in enumerate(CASES):
                    started = time.monotonic()
                    ticket = create_ticket(str(90000+index), title, description)
                    restored = get_ticket(ticket.ticket_id)
                    routing = restored.routing or {}
                    correct = routing.get('status') == 'assigned' and routing.get('category') == expected
                    found = list_tickets(player_uid=ticket.player_uid, queue=expected)[1]
                    record = {'title': title, 'description': description, 'expected_category': expected,
                              'actual_routing': routing, 'correct': correct, 'score': float(correct),
                              'persisted': restored.routing == ticket.routing, 'queue_count': found,
                              'seconds': round(time.monotonic()-started, 3)}
                    records.append(record)
                    output.write_text(json.dumps({'model_calls': calls, 'cases': records}, ensure_ascii=False, indent=2), encoding='utf-8')
                    print(json.dumps(record, ensure_ascii=False), flush=True)
                assert calls == 5
                assert all(r['correct'] and r['persisted'] and r['queue_count'] == 1 for r in records)
        finally:
            ticket_visitor.reset(token)
            if old_path is None:
                os.environ.pop('DEMO_TICKET_DB_PATH', None)
            else:
                os.environ['DEMO_TICKET_DB_PATH'] = old_path
    print('PASS five real classifications, persistence and queue selection; exactly five model calls.', flush=True)

if __name__ == '__main__':
    main()
