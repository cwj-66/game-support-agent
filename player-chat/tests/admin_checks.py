"""Run python -X utf8 tests/admin_checks.py against the local Vite preview.

Requires Python Playwright and Edge. Override ADMIN_TEST_BASE for another port.
All API requests, including writes and the new tickets tab, are intercepted.
"""
from datetime import datetime, timedelta, timezone
import os
import re
import unittest
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from ui_checks import BASE as DEFAULT_BASE, TASK, TICKET

BASE = os.environ.get('ADMIN_TEST_BASE', DEFAULT_BASE).rstrip('/')


class StaffChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(channel='msedge')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        now = datetime.now(timezone.utc)
        earlier = (now - timedelta(seconds=85)).isoformat()
        self.tasks = [
            dict(TASK, player_uid='10003', handoff_id='transfer-a', joined=False, idle_deadline=None),
            dict(TASK, player_uid='10004', handoff_id='transfer-b', session_id='10004_b', joined=True,
                 user_query='启动异常', last_user_at=earlier, last_agent_at=earlier, idle_deadline=None),
            dict(TASK, player_uid='10005', handoff_id='transfer-c', session_id='10005_c', joined=True,
                 user_query='封禁申诉', last_user_at=earlier, last_agent_at=now.isoformat(),
                 idle_deadline=(now + timedelta(seconds=45)).isoformat()),
        ]
        self.ticket = dict(TICKET, agent_reply='请提供订单编号')
        self.reviews, self.requests, self.errors = [], [], []
        self.context = self.browser.new_context(locale='zh-CN', viewport=dict(width=1440, height=900))
        self.context.route('**/preview.js', lambda r: r.fulfill(content_type='text/javascript', body=''))
        self.context.route('**/api/v1/**', self.fixture)
        self.context.on('weberror', lambda e: self.errors.append(str(e.error)))
        self.page = self.context.new_page()
        self.page.set_default_timeout(6000)

    def tearDown(self):
        self.context.close()
        self.assertFalse(self.errors)

    def fixture(self, route):
        url = urlsplit(route.request.url)
        path = url.path.split('/api/v1/')[-1]
        self.requests.append((path, parse_qs(url.query)))
        if path == 'human/pending':
            return route.fulfill(json=dict(items=self.tasks, total=len(self.tasks)))
        if path.startswith('human/join/'):
            return route.fulfill(json=dict(success=True))
        if path.startswith('human/assist/'):
            return route.fulfill(json=dict(issue='玩家反馈', verified=['已核实'] * 8))
        if path.startswith('human/history/'):
            return route.fulfill(json=dict(messages=[
                dict(role='user', id='1', content='【系统提示】本次接待已结束', is_system=False),
                dict(role='human_agent', id='2', content='【系统提示】人工客服已接入', is_system=True),
                dict(role='human_agent', id='3', content='【系统提示】人工客服已接入', is_system=False),
            ]))
        if path.startswith('human/review/'):
            self.reviews.append(route.request.post_data_json)
            return route.fulfill(json=dict(success=True))
        if path == 'ticket/stats':
            return route.fulfill(json=dict(total=1, processing=1, resolved=0, pending=0, escalated=0))
        if path == 'ticket/admin/list':
            return route.fulfill(json=dict(tickets=[self.ticket], total=1))
        if path == 'ticket/admin/TK-123456' and route.request.method == 'GET':
            return route.fulfill(json=self.ticket)
        route.abort()

    def open_session(self, uid='10003'):
        self.page.locator('.ant-table-row', has_text='UID '+uid).locator('.enter-btn').click()
        reply = self.page.locator('#agent-reply')
        expect(reply).to_be_visible()
        return reply

    def open_ticket(self):
        self.page.goto(BASE+'/admin/tickets')
        self.page.locator('.ticket-link').click()
        reply = self.page.locator('#ticket-reply')
        expect(reply).to_be_visible()
        return reply

    def versioned_session(self):
        self.dialogue = [dict(role='user', id='q1', content='第一次提问')]
        self.page.route('**/human/history/*', lambda r: r.fulfill(json=dict(
            messages=self.dialogue, latest_message_id=self.dialogue[-1]['id'])))
        self.page.goto(BASE+'/admin')
        reply = self.open_session()
        expect(self.page.locator('.chat-bubble')).to_have_text('第一次提问')
        return reply

    def incoming(self, version):
        self.dialogue.append(dict(role='user', id=version, content='玩家补充 '+version))
        self.page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(self.page.locator('.chat-bubble').last).to_have_text('玩家补充 '+version)

    def test_history_from_closed_handoff_exits_without_false_failure(self):
        p = self.page
        reply = self.versioned_session()
        reply.fill('之前的草稿不能转入下次接待')
        # A delayed queue refresh must not keep the ended drawer open or display an error.
        pending = []
        p.route('**/human/pending*', lambda route: pending.append(route))
        p.route('**/human/history/*', lambda r: r.fulfill(status=409, json=dict(error_code='human_closed')))
        p.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(p.get_by_text('本次接待已结束', exact=True)).to_be_visible(timeout=2500)
        expect(reply).not_to_be_visible()
        expect(p.get_by_text('对话记录加载失败。', exact=True)).to_have_count(0)
        expect(p.locator('.ant-table-row', has_text='UID 10003')).to_have_count(0)
        expect(p.locator('.ant-table-row', has_text='UID 10004')).to_have_count(1)
        self.assertFalse(self.reviews)
        for route in pending:
            route.fulfill(json=dict(items=self.tasks[1:], total=2))

    def test_history_failure_stays_retryable(self):
        p = self.page
        reply = self.versioned_session()
        reply.fill('待核对的草稿')
        p.route('**/human/history/*', lambda r: r.fulfill(status=503, json=dict(detail='busy')))
        p.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(p.get_by_text('对话记录加载失败。', exact=True)).to_be_visible()
        expect(p.get_by_role('button', name='发送', exact=True)).to_be_disabled()
        expect(reply).to_have_value('待核对的草稿')
        p.route('**/human/history/*', lambda r: r.fulfill(json=dict(
            messages=self.dialogue, latest_message_id='q1')))
        p.get_by_role('button', name='重新加载', exact=True).click()
        expect(p.get_by_role('button', name='发送', exact=True)).to_be_enabled()
        expect(reply).to_have_value('待核对的草稿')
        self.assertFalse(self.reviews)

    def test_queue_filters_order_wait_and_player_ticket_link(self):
        p = self.page
        p.goto(BASE+'/admin')
        expect(p.locator('.stat-value')).to_have_text(['1', '1', '1', '45秒', '45秒'])
        expect(p.locator('.ticket-id')).to_have_text(['UID 10004', 'UID 10003', 'UID 10005'])
        p.locator('.queue-label .glass-select').click()
        p.get_by_role('option', name='待接待').click()
        expect(p.locator('.ticket-id')).to_have_text('UID 10003')
        reply = self.open_session()
        reply.fill('正在核对')
        expect(p.locator('.chat-bubble-row.user')).to_contain_text('【系统提示】本次接待已结束')
        expect(p.locator('.chat-bubble-row.human')).to_contain_text('【系统提示】人工客服已接入')
        expect(p.locator('.chat-notice')).to_have_text('人工客服已接入')
        for action in ('join', 'history', 'assist'):
            self.assertIn(('human/'+action+'/'+TASK['session_id'], {'handoff_id': ['transfer-a']}), self.requests)
        with p.expect_popup() as popup:
            p.get_by_role('link', name='玩家工单').click()
        tickets = popup.value
        expect(tickets.locator('.ticket-link')).to_be_visible()
        search = tickets.locator('input[aria-label="按玩家 UID 查找"]')
        expect(search).to_have_value('10003')
        self.assertIn(('ticket/admin/list', dict(page=['1'], page_size=['10'], player_uid=['10003'])), self.requests)
        search.fill('10004')
        search.press('Enter')
        expect(search).to_have_value('10004')
        expect(tickets).to_have_url(BASE+'/admin/tickets?player_uid=10004')
        tickets.close()
        expect(reply).to_have_value('正在核对')

    def test_last_message_and_editable_quick_reply(self):
        p = self.page
        p.set_viewport_size(dict(width=320, height=620))
        self.tasks[0].update(last_message='我还有一个问题', last_sender='player')
        p.goto(BASE+'/admin')
        expect(p.locator('.queue-table')).to_contain_text('玩家 · 我还有一个问题')
        reply = self.open_session()
        p.locator('.quick-replies').click()
        p.get_by_role('option', name='活动奖励').click()
        expect(reply).to_be_focused()
        self.assertIn('活动名称', reply.input_value())
        expect(p.locator('.quick-replies .ant-select')).to_have_class(re.compile('.*ant-select-disabled.*'))
        self.assertFalse(self.reviews)
        self.assertTrue(p.locator('.reply-actions').evaluate('el=>el.scrollWidth <= el.clientWidth + 1'))
        edited = reply.input_value() + ' 我会帮您核对。'
        reply.fill(edited)
        reply.press('Enter')
        expect(reply).to_have_value('')
        self.assertEqual([review['reply'] for review in self.reviews], [edited])

    def test_reopen_drafts_only_for_same_handoff(self):
        p = self.page
        held = {}
        stale = dict(history=dict(messages=[dict(role='user', content='甲的旧记录')]),
                     assist=dict(issue='甲的旧摘要'), draft=dict(draft='甲的旧建议'))

        def hold(route):
            action = urlsplit(route.request.url).path.rsplit('/', 2)[1]
            if action in held:
                return route.fallback()
            held[action] = route

        for action in ('assist', 'draft'):
            p.route('**/human/'+action+'/'+TASK['session_id']+'*', hold)
        p.goto(BASE+'/admin')
        first = self.open_session()
        p.get_by_role('button', name='生成草稿').click()
        # Drafts can only start after the first history load. Hold the next refresh.
        p.route('**/human/history/'+TASK['session_id']+'*', hold)
        with p.expect_request('**/human/history/*'):
            p.evaluate("window.dispatchEvent(new Event('focus'))")
        first.fill('玩家甲的草稿')
        first.press('Enter')
        expect(p.get_by_role('button', name='发送', exact=True)).to_be_disabled()
        self.assertFalse(self.reviews)
        p.keyboard.press('Escape')
        expect(p.locator('#agent-reply')).to_have_count(0)
        other = self.open_session('10004')
        expect(p.locator('.chat-notice')).to_be_visible()
        for action, data in stale.items():
            held[action].fulfill(json=data)
        p.wait_for_load_state('networkidle')
        expect(p.locator('.drawer-body')).not_to_contain_text('甲的旧')
        expect(other).to_have_value('')
        other.fill('玩家乙的草稿')
        p.keyboard.press('Escape')
        expect(other).to_have_count(0)
        reply = self.open_session()
        expect(reply).to_have_value('玩家甲的草稿')
        self.tasks[0]['handoff_id'] = 'transfer-new'
        p.route('**/human/review/*', lambda r: r.fulfill(status=409, json=dict(error_code='human_closed')))
        reply.press('Enter')
        expect(reply).to_have_count(0)
        expect(self.open_session()).to_have_value('')
        self.assertIn(('human/join/'+TASK['session_id'], {'handoff_id': ['transfer-new']}), self.requests)

    def test_slow_draft_after_send_and_confirm_close(self):
        p = self.page
        held = []
        p.route('**/human/draft/*', lambda r: held.append(r))
        p.goto(BASE+'/admin')
        reply = self.open_session()
        p.get_by_role('button', name='生成草稿').click()
        reply.fill('手动回复')
        reply.press('Enter')
        expect(reply).to_have_value('')
        self.assertEqual(parse_qs(urlsplit(held[0].request.url).query), {'handoff_id': ['transfer-a']})
        held[0].fulfill(json=dict(draft='旧的 AI 建议'))
        expect(p.get_by_role('button', name='生成草稿')).to_be_enabled()
        expect(reply).to_have_value('')
        reply.fill('还没写完')
        p.get_by_role('button', name='结束接待', exact=True).click()
        p.get_by_role('button', name='取消').click()
        self.assertEqual(len(self.reviews), 1)
        expect(reply).to_have_value('还没写完')
        p.get_by_role('button', name='结束接待', exact=True).click()
        p.get_by_role('button', name='不发送，结束接待').click()
        expect(reply).to_have_count(0)
        self.assertEqual([(r['action'], r['reply']) for r in self.reviews],
                         [('continue', '手动回复'), ('close', None)])

    def test_late_draft_and_reopening_after_player_update(self):
        p = self.page
        drafts, history = [], []
        p.route('**/human/draft/*', lambda r: drafts.append(r))
        reply = self.versioned_session()
        generate = p.get_by_role('button', name='生成草稿')
        generate.click()
        self.incoming('q2')
        drafts[0].fulfill(json=dict(draft='针对旧问题', latest_message_id='q1'))
        expect(generate).to_be_enabled()
        expect(reply).to_have_value('')
        generate.click()
        drafts[1].fulfill(json=dict(draft='针对第二次提问', latest_message_id='q2'))
        expect(reply).to_have_value('针对第二次提问')
        self.assertEqual([parse_qs(urlsplit(r.request.url).query)['expected_message_id'] for r in drafts],
                         [['q1'], ['q2']])
        p.keyboard.press('Escape')
        expect(reply).to_have_count(0)
        p.route('**/human/history/*', lambda r: history.append(r))
        reply = self.open_session()
        expect(p.get_by_role('button', name='发送', exact=True)).to_be_disabled()
        expect(p.get_by_role('button', name='结束接待', exact=True)).to_be_disabled()
        reply.press('Enter')
        self.assertFalse(self.reviews)
        history[0].fulfill(json=dict(latest_message_id='q3', messages=[dict(role='user', id='q3', content='新问题')]))
        expect(p.locator('.chat-bubble')).to_have_text('新问题')
        expect(reply).to_have_value('')
        self.assertFalse(self.reviews)

    def test_changed_dialogue_cancels_close_and_keeps_edited_reply(self):
        p = self.page
        conflict = dict(error_code='dialogue_changed', message='对话有新消息，请核对后重试。')

        def draft(route):
            if len(self.dialogue) == 1:
                self.dialogue.append(dict(role='user', id='q2', content='新消息'))
                return route.fulfill(status=409, json=conflict)
            route.fulfill(json=dict(latest_message_id='q2', draft='建议回复'))

        def review(route):
            self.reviews.append(route.request.post_data_json)
            if len(self.reviews) == 1:
                self.dialogue.append(dict(role='human_agent', id='q4', content='另一位客服已答复'))
                return route.fulfill(status=409, json=conflict)
            route.fulfill(json=dict(success=True))

        p.route('**/human/draft/*', draft)
        p.route('**/human/review/*', review)
        reply = self.versioned_session()
        generate = p.get_by_role('button', name='生成草稿')
        generate.click()
        expect(p.get_by_text(conflict['message']).first).to_be_visible()
        expect(p.locator('.chat-bubble').last).to_have_text('新消息')
        generate.click()
        expect(reply).to_have_value('建议回复')
        reply.fill('客服改过的建议回复')
        close = p.get_by_role('button', name='结束接待', exact=True)
        close.click()
        finish = p.get_by_role('button', name='发送并结束')
        expect(finish).to_be_visible()
        self.incoming('q3')
        expect(finish).not_to_be_visible()
        expect(reply).to_have_value('客服改过的建议回复')
        reply.press('Enter')
        expect(p.locator('.chat-bubble').last).to_have_text('另一位客服已答复')
        expect(p.get_by_role('button', name='重试发送')).to_have_count(0)
        expect(reply).to_have_value('客服改过的建议回复')
        close.click()
        finish.click()
        expect(reply).to_have_count(0)
        self.assertEqual([(r['action'], r['expected_message_id']) for r in self.reviews],
                         [('continue', 'q3'), ('close', 'q4')])
        self.assertNotEqual(self.reviews[0]['client_request_id'], self.reviews[1]['client_request_id'])

    def test_lost_ack_cannot_send_again_on_close(self):
        p = self.page

        def submit(route):
            self.reviews.append(route.request.post_data_json)
            if len(self.reviews) == 1:
                self.dialogue.append(dict(role='human_agent', id='a1', content='这条回复已经送达'))
                return route.abort()
            route.fulfill(json=dict(success=True))

        p.route('**/human/review/*', submit)
        reply = self.versioned_session()
        reply.fill('这条回复已经送达')
        reply.press('Enter')
        expect(p.locator('.chat-bubble').last).to_have_text('这条回复已经送达')
        close = p.get_by_role('button', name='结束接待', exact=True)
        close.click()
        expect(p.get_by_role('button', name='发送并结束')).to_be_disabled()
        p.get_by_role('button', name='取消').click()
        p.get_by_role('button', name='重试发送').click()
        expect(reply).to_have_value('')
        self.assertEqual(self.reviews[0], self.reviews[1])
        close.click()
        expect(reply).to_have_count(0)
        self.assertEqual([r['expected_message_id'] for r in self.reviews], ['q1', 'q1', 'a1'])
        self.assertIsNone(self.reviews[2]['reply'])

    def test_retry_identity_unicode_limit_and_send_on_close(self):
        def submit(route):
            self.reviews.append(route.request.post_data_json)
            if len(self.reviews) == 1:
                return route.abort()
            route.fulfill(json=dict(success=True))

        p = self.page
        p.route('**/human/review/*', submit)
        p.goto(BASE+'/admin')
        reply = self.open_session()
        text = '字' * 1999 + '🦊'
        reply.fill(text+'尾')
        reply.press('Enter')
        expect(p.locator('#agent-reply-limit')).to_be_visible()
        self.assertFalse(self.reviews)
        reply.fill(text)
        reply.press('Enter')
        p.get_by_role('button', name='重试发送').click()
        expect(reply).to_have_value('')
        self.assertEqual(self.reviews[0], self.reviews[1])
        self.assertEqual(self.reviews[0]['reply'], text)
        self.assertEqual(self.reviews[0]['handoff_id'], 'transfer-a')
        self.assertRegex(self.reviews[0]['client_request_id'], r'^[A-Za-z0-9_-]{8,64}$')
        reply.fill('已解决')
        p.get_by_role('button', name='结束接待', exact=True).click()
        p.get_by_role('button', name='发送并结束').click()
        expect(reply).to_have_count(0)
        self.assertEqual((self.reviews[-1]['action'], self.reviews[-1]['reply']), ('close', '已解决'))
        self.assertNotEqual(self.reviews[-1]['client_request_id'], self.reviews[0]['client_request_id'])

    def test_drawer_no_overlap_on_short_screens(self):
        p = self.page
        p.goto(BASE+'/admin')
        self.open_session('10005')
        expect(p.locator('.idle-warn')).to_contain_text('后自动结束接待')
        expect(p.locator('.chat-notice')).to_be_visible()
        for width, height in ((320, 600), (390, 844), (1280, 720)):
            with self.subTest(width=width):
                p.set_viewport_size(dict(width=width, height=height))
                history = p.locator('.chat-history').bounding_box()
                composer = p.locator('.reply-area').bounding_box()
                self.assertGreater(history['height'], 80)
                self.assertLessEqual(history['y'] + history['height'], composer['y'])
                self.assertTrue(p.locator('.ant-drawer-body').evaluate('el=>el.scrollWidth<=el.clientWidth+1'))

    def test_assignment_conflict_keeps_draft(self):
        assignments = []
        classified = '2026-12-27T00:00:00Z'

        def assign(route):
            assignments.append(route.request.post_data_json)
            if len(assignments) == 1:
                self.ticket['routing'] = dict(status='assigned', category='technical',
                                              assignee_id='客服A', classified_at=classified)
                return route.fulfill(status=409, json={})
            self.ticket['routing'].update(category='payment', assignee_id='客服B')
            route.fulfill(json=self.ticket)

        p = self.page
        p.route('**/ticket/admin/TK-123456/assign', assign)
        edit = self.open_ticket()
        expect(edit).to_have_value('请提供订单编号')
        edit.fill('核实中的草稿')
        for attempt in range(2):
            p.locator('#ticket-assignee').click()
            p.get_by_role('option', name='充值支付客服').click()
            p.get_by_role('button', name='确认分派').click()
            if not attempt:
                expect(p.locator('.queue-error')).to_contain_text('工单分派已变更')
                p.get_by_role('button', name='重新打开').click()
            expect(edit).to_be_enabled()
            expect(edit).to_have_value('核实中的草稿')
        expect(p.locator('.admin-ticket-drawer')).to_contain_text('客服B')
        self.assertEqual(assignments, [dict(category='payment', expected_classified_at=None),
                                       dict(category='payment', expected_classified_at=classified)])

    def test_validate_result_and_reload_conflicting_ticket(self):
        writes = []

        def update(route):
            writes.append(route.request.post_data_json)
            if len(writes) == 1:
                self.ticket['agent_reply'] = '其他客服已核对'
                return route.fulfill(status=409, json={})
            self.ticket.update(status='resolved', agent_reply=writes[-1]['agent_reply'])
            route.fulfill(json=self.ticket)

        p = self.page
        p.route('**/ticket/TK-123456', update)
        edit = self.open_ticket()
        save = p.get_by_role('button', name='保存处理结果')
        p.locator('#ticket-status').click()
        p.get_by_role('option', name='已解决').click()
        edit.fill('   ')
        expect(p.locator('#ticket-reply-error')).to_contain_text('请先填写')
        expect(save).to_be_disabled()
        edit.fill('字' * 2000 + '🦊')
        expect(save).to_be_disabled()
        edit.fill('字' * 1999 + '🦊')
        expect(save).to_be_enabled()
        edit.fill('已补发月卡')
        save.click()
        expect(p.locator('.queue-error')).to_contain_text('工单已被修改')
        p.get_by_role('button', name='重新打开').click()
        expect(edit).to_have_value('其他客服已核对')
        p.get_by_role('button', name='恢复上次草稿').click()
        expect(edit).to_have_value('已补发月卡')
        p.locator('#ticket-status').click()
        p.get_by_role('option', name='已解决').click()
        save.click()
        expect(p.locator('#ticket-assignee')).to_have_count(0)
        expect(p.locator('.ticket-table .ant-table-row td').nth(4)).to_have_text('—')
        self.assertEqual([w['expected_reply'] for w in writes], ['请提供订单编号', '其他客服已核对'])

    def test_improvement_edit_conflict_reload_and_retest_on_mobile(self):
        item = dict(id=1, revision='r1', source='feedback', status='labeled', player_uid='10003',
                    question='订单编号应该填哪一项？', cause='wrong_answer', created_at='2026-12-23T00:00:00',
                    dialogue=[dict(role='user', content='订单编号应该填哪一项？')],
                    correct_answer='请提供订单编号', retest_answer='请提供支付流水号',
                    retest_at='2026-12-23T04:00:00')
        writes, retests = [], []

        def handle(route):
            if route.request.method == 'PATCH':
                body = route.request.post_data_json
                writes.append(body)
                if len(writes) == 1:
                    item.update(correct_answer='客服乙已更新', revision='r2', retest_answer=None, retest_at=None)
                    return route.fulfill(status=409, json=dict(detail='这条记录已更新，请查看最新版本'))
                item.update(status=body['status'], correct_answer=body['correct_answer'], revision='r3')
                return route.fulfill(json=item)
            if route.request.method == 'POST':
                return retests.append(route)
            if route.request.url.endswith('/1'):
                return route.fulfill(json=item)
            route.fulfill(json=dict(items=[item], total=1, counts=dict(open=0, labeled=1, resolved=0, ignored=0)))

        p = self.page
        p.set_viewport_size(dict(width=320, height=600))
        p.route('**/api/v1/improvements**', handle)
        p.goto(BASE+'/admin/improvements')
        expect(p.locator('.ticket-title')).to_have_text(item['question'])
        self.assertEqual(p.locator('.improvement-stats dt').evaluate_all(
            'els => new Set(els.map(e => e.getBoundingClientRect().top)).size'), 1)
        p.locator('.ticket-link').click()
        edit = p.locator('#improve-answer')
        expect(p.locator('.chat-bubble')).to_have_text(item['question'])
        expect(p.locator('.retest-result dd').nth(0)).to_have_text(item['retest_answer'])
        expect(p.locator('.retest-result dd').nth(1)).to_have_text(item['correct_answer'])
        expect(edit).to_have_value('请提供订单编号')
        text = '字' * 1999 + '🦊'
        edit.fill(text)
        expect(edit).to_have_value(text)
        expect(p.get_by_role('button', name='保存标注')).to_be_enabled()
        edit.fill(text+'尾')
        expect(p.get_by_role('button', name='保存标注')).to_be_disabled()
        expect(p.locator('#improve-answer-error')).to_be_visible()
        edit.fill('客服甲的修改')
        expect(p.locator('.retest-result')).to_have_count(0)
        p.get_by_role('button', name='保存标注').click()
        expect(p.locator('.improvement-drawer .queue-error')).to_contain_text('这条记录已更新')
        self.assertTrue(p.locator('.ant-drawer-body').evaluate('el=>el.scrollWidth<=el.clientWidth+1'))
        p.get_by_role('button', name='查看最新版本').click()
        p.get_by_role('button', name='放弃并重新加载').click()
        expect(edit).to_have_value('客服乙已更新')
        edit.fill('已核实的新答案')
        p.get_by_role('button', name='保存标注').click()
        p.get_by_role('button', name='重新提问').click()
        expect(edit).not_to_be_editable()
        expect(p.locator('#improve-question')).not_to_be_editable()
        self.assertEqual([w['expected_revision'] for w in writes], ['r1', 'r2'])
        self.assertEqual(retests[0].request.post_data_json['expected_revision'], 'r3')
        item.update(retest_answer='已核实的新答案', retest_at='2026-12-27T00:00:00', revision='r4')
        retests[0].fulfill(json=item)
        expect(p.get_by_role('button', name='标为已解决')).to_be_enabled()
        p.locator('#improve-question').fill('补充一个问题')
        expect(p.get_by_role('button', name='标为已解决')).to_have_count(0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
