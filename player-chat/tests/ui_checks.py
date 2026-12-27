"""Run against the local player-chat preview with python -X utf8 tests/ui_checks.py.
Requires Python Playwright and Edge. Stub every write in a fresh browser context.
"""
import unittest
from playwright.sync_api import sync_playwright, expect

BASE = 'http://127.0.0.1:5174'
PLAYER = dict(uid='10003', nickname='玩家3', status='normal', server_id='s2')
TASK = dict(session_id='10003_test-session', user_query='月卡没有到账',
            agent_response='请保留支付凭证', interrupt_reason='需要核对支付记录',
            risk_level='low', wait_time_seconds=45)
TICKET = dict(ticket_id='TK-123456', title='月卡充值核实', status='processing',
              description='之前扣款了，未到账。', priority='P1', player_uid='10003',
              category='payment', created_at='2026-08-31T10:20:30Z')


class BrowserChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(channel='msedge')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.page = self.browser.new_page(locale='zh-CN', viewport=dict(width=1440, height=900))
        self.page.set_default_timeout(4000)
        self.errors = []
        self.page.on('pageerror', lambda err: self.errors.append(str(err)))
        self.page.route('**/preview.js', lambda r: r.fulfill(content_type='text/javascript', body=''))
        self.page.route('**/api/v1/**', self.fixture)

    def tearDown(self):
        self.page.close()
        self.assertFalse(self.errors)

    def fixture(self, route):
        path = route.request.url.split('/api/v1/')[-1].split('?')[0]
        if path == 'demo/players':
            return route.fulfill(json=[PLAYER, dict(PLAYER, uid='10001', nickname='玩家1')])
        if path == 'demo/login':
            return route.fulfill(json=dict(token='local', player=PLAYER))
        if path == 'human/pending':
            return route.fulfill(json=dict(items=[TASK]))
        if path.startswith('human/join/'):
            return route.fulfill(json=dict(success=True))
        if path.startswith('human/history/'):
            return route.fulfill(json=dict(messages=[dict(role='user', content=f'第 {n} 条消息') for n in range(24)]))
        if path == 'ticket/stats':
            return route.fulfill(json=dict(total=1, processing=1, resolved=0, pending=0, escalated=0))
        if path.endswith('/list'):
            return route.fulfill(json=dict(tickets=[TICKET], total=1))
        if path.endswith('/TK-123456') and route.request.method == 'GET':
            return route.fulfill(json=TICKET)
        route.abort()

    def open_chat(self):
        self.page.goto(BASE+'/')
        chat = self.page.locator('#chat-input')
        expect(chat).to_be_visible()
        return chat

    def join(self):
        self.page.goto(BASE+'/admin')
        self.page.locator('.enter-btn').first.click()
        reply = self.page.locator('#agent-reply')
        expect(reply).to_be_visible()
        return reply

    def test_label_improvement(self):
        item = dict(id=1, source='feedback', status='open', player_uid='10003', question='被盗能补偿吗？', dialogue=[
            dict(role='user', content='被盗能补偿吗？'), dict(role='agent', content='暂时查不到。')],
            cause=None, correct_answer=None, retest_answer=None, created_at='2026-12-23T00:29:00')
        saved = []

        def improvements(route):
            if route.request.method == 'PATCH':
                saved.append(route.request.post_data_json)
                return route.fulfill(json=dict(item, status='labeled', cause='missing_doc', correct_answer='不能'))
            route.fulfill(json=dict(items=[item], total=1, counts=dict(open=1, labeled=0, resolved=0, ignored=0)))
        self.page.route('**/api/v1/improvements**', improvements)
        self.page.goto(BASE+'/admin/improvements')
        self.page.locator('.ticket-link').click()
        save = self.page.get_by_role('button', name='保存标注')
        expect(save).to_be_disabled()
        self.page.locator('#improve-cause').click()
        self.page.locator('.ant-select-item-option', has_text='缺资料').click()
        self.page.locator('#improve-answer').fill('不能')
        save.click()
        expect(self.page.get_by_role('button', name='重新提问')).to_be_enabled()
        self.assertEqual((saved[0]['status'], saved[0]['cause'], saved[0]['correct_answer']), ('labeled', 'missing_doc', '不能'))

    def test_one_submission(self):
        requests = []
        self.page.route('**/human/review/*', lambda route: requests.append(route))
        reply = self.join()
        reply.fill('我来核实')
        reply.press('Enter')
        reply.press('Enter')
        self.page.wait_for_timeout(150)
        self.assertEqual(len(requests), 1)
        requests[0].fulfill(json=dict(success=True))
        expect(self.page.locator('#agent-reply')).to_have_value('')

    def test_untouched_ai_draft_is_not_sent_on_close(self):
        sent = []
        self.page.route('**/human/assist/*', lambda r: r.fulfill(json=dict(issue='月卡未到账', verified=['工单 TK-1 处理中'], unverified=['充值30元'])))
        self.page.route('**/human/draft/*', lambda r: r.fulfill(json=dict(draft='您好，还在核对。')))
        self.page.route('**/human/review/*', lambda r: (sent.append(r.request.post_data_json), r.fulfill(json=dict(success=True))))
        reply = self.join()
        expect(self.page.locator('.task-summary')).to_contain_text('充值30元')
        self.page.get_by_role('button', name='生成草稿').click()
        expect(reply).to_have_value('您好，还在核对。')
        self.page.get_by_role('button', name='结束接待').click()
        expect(reply).to_have_count(0)
        self.assertEqual((sent[0]['action'], sent[0]['reply']), ('close', None))

    def test_draft_failure_keeps_manual_reply(self):
        self.page.route('**/human/draft/*', lambda r: r.fulfill(status=503, json=dict(detail='草稿没有生成出来，请直接回复')))
        reply = self.join()
        self.page.get_by_role('button', name='生成草稿').click()
        expect(self.page.get_by_text('草稿没有生成出来，请直接回复')).to_be_visible()
        reply.fill('我来核实')
        expect(self.page.locator('.reply-actions').get_by_role('button', name='发送')).to_be_enabled()

    def test_draft_survives_slow_send(self):
        requests = []
        self.page.route('**/human/review/*', lambda route: requests.append(route))
        reply = self.join()
        reply.fill('我来核实')
        reply.press('Enter')
        reply.fill('还有一个问题')
        requests[0].fulfill(json=dict(success=True))
        expect(self.page.locator('.reply-actions').get_by_role('button', name='发送')).to_be_enabled()
        self.assertEqual(reply.input_value(), '还有一个问题')

    def test_ime(self):
        requests = []
        self.page.route('**/human/review/*', lambda route: requests.append(route))
        reply = self.join()
        reply.fill('正在选字')
        reply.dispatch_event('keydown', dict(key='Enter', code='Enter', keyCode=13, isComposing=True))
        self.page.wait_for_timeout(120)
        self.assertEqual(len(requests), 0)

    def test_scroll_during_poll(self):
        self.join()
        log = self.page.locator('.chat-history')
        expect(log.locator('.chat-bubble')).to_have_count(24)
        self.page.wait_for_timeout(500)
        self.assertGreater(log.evaluate('e=>e.scrollTop'), 0)
        log.evaluate('e=>e.scrollTop=12')
        self.page.wait_for_timeout(3200)
        self.assertLess(log.evaluate('e=>e.scrollTop'), 15)

    def test_queue_load_failure(self):
        fail = lambda route: route.fulfill(status=503)
        self.page.route('**/human/pending', fail)
        self.page.goto(BASE+'/admin')
        expect(self.page.locator('.queue-error')).to_be_visible()
        self.assertNotIn('暂无等待接待的玩家', self.page.locator('body').inner_text())
        self.page.unroute('**/human/pending', fail)
        self.page.get_by_role('button', name='重新加载').click()
        expect(self.page.locator('.enter-btn')).to_be_visible()

    def test_slow_login_after_navigation(self):
        requests = []
        self.open_chat()
        self.page.route('**/demo/login', lambda route: requests.append(route))
        self.page.locator('.topnav a').last.click()
        self.page.locator('.account-enter').last.click()
        self.page.locator('.topnav a').nth(1).click()
        expect(self.page.locator('.ticket-reader')).to_be_visible()
        requests[0].fulfill(json=dict(token='second', player=dict(PLAYER, uid='10001', nickname='玩家1')))
        self.page.wait_for_timeout(350)
        self.assertEqual(self.page.url, BASE+'/tickets')
        expect(self.page.locator('.account-pill-text')).to_contain_text('10003')

    def test_limit(self):
        chat = self.open_chat()
        requests = []
        self.page.route('**/chat/stream', lambda route: requests.append(route))
        text = '充值异常后提示错误'*222 + '🦊月卡'
        self.assertEqual(len(text), 2001)
        chat.fill(text)
        chat.press('Enter')
        expect(self.page.locator('#chat-limit')).to_be_visible()
        self.assertEqual(len(requests), 0)
        self.assertEqual(chat.input_value(), text)
        chat.fill(text[:-1])
        chat.press('Enter')
        self.page.wait_for_timeout(150)
        self.assertEqual(requests[0].request.post_data_json['message'], text[:-1])
        requests[0].fulfill(content_type='text/event-stream', body='data: {"type":"done","response":"ok"}\n\n')
        expect(self.page.locator('.is-stop')).to_have_count(0)

    def test_interrupted_reload(self):
        self.open_chat()
        self.page.evaluate("""() => {
          const key='demo-chat:10003'
          const s=JSON.parse(sessionStorage.getItem(key))
          s.messages.push({id:113, role:'agent', loading:true, content:'正在处理...'})
          sessionStorage.setItem(key, JSON.stringify(s))
        }""")
        self.page.reload()
        expect(self.page.locator('.msg-text').last).to_be_visible()
        self.assertIn('中断', self.page.locator('.msg-text').last.inner_text())

    def test_network_error(self):
        chat = self.open_chat()
        self.page.route('**/chat/stream', lambda route: route.abort())
        chat.fill('充值未到账')
        chat.press('Enter')
        expect(self.page.locator('.trace-error')).to_be_visible()
        self.assertIn('网络', self.page.locator('.msg-text').last.inner_text())
        expect(chat).to_have_value('充值未到账')

    def test_older_save_cannot_override_filters(self):
        p = self.page
        writes = []
        p.route('**/ticket/TK-123456', lambda route: writes.append(route))
        def respond(route):
            rows = [] if 'status=resolved' in route.request.url else [TICKET]
            route.fulfill(json=dict(tickets=rows, total=len(rows)))
        p.route('**/ticket/admin/list?*', respond)
        p.goto(BASE+'/admin/tickets')
        p.locator('.ticket-link').click()
        p.locator('#ticket-reply').fill('核对中')
        p.locator('.ticket-editor .btn').click()
        p.locator('.ant-drawer-close').click()
        p.locator('.tickets-filter').click()
        p.get_by_role('option', name='已解决').click()
        expect(p.locator('.tickets-empty')).to_be_visible()
        writes[0].fulfill(json=TICKET)
        p.wait_for_timeout(450)
        self.assertEqual(p.locator('.ticket-link').count(), 0)

    def test_last_page_disappears(self):
        p = self.page
        seen = []

        def respond(route):
            last = 'page=2' in route.request.url
            seen.append(last)
            rows = [dict(TICKET, ticket_id=f'TK-{index}') for index in range(10)]
            route.fulfill(json=dict(tickets=[] if last else rows, total=10 if True in seen else 11))
        p.route('**/ticket/list?*', respond)
        self.open_chat()
        p.locator('.topnav a').nth(1).click()
        p.locator('.ant-pagination-next').click()
        p.wait_for_timeout(600)
        self.assertEqual(seen[-3:], [False, True, False])
        expect(p.locator('.ticket-card')).to_have_count(10)

    def test_trailing_slash(self):
        self.open_chat()
        self.page.goto(BASE+'/chat/')
        expect(self.page.locator('#chat-input')).to_be_visible()


    def test_stats_retry(self):
        p = self.page
        # React 开发模式会重复执行加载，所以失败要一直保持到点重试为止。
        fail = lambda route: route.fulfill(status=503)
        p.route('**/ticket/stats', fail)
        p.goto(BASE+'/admin/tickets')
        expect(p.locator('.ticket-link')).to_be_visible()
        expect(p.get_by_role('button', name='重试统计')).to_be_visible()
        p.unroute('**/ticket/stats', fail)
        p.get_by_role('button', name='重试统计').click()
        expect(p.locator('.stat-value').first).to_have_text('1')
        expect(p.locator('.queue-error')).to_have_count(0)

    def test_queue_pagination_and_width(self):
        p = self.page
        items = [dict(TASK, session_id=f'10003_test-{n:04d}', user_query='核实支付记录') for n in range(1000)]
        p.route('**/human/pending', lambda r: r.fulfill(json=dict(items=items)))
        p.goto(BASE+'/admin')
        expect(p.locator('.stat-value').first).to_have_text('1000')
        expect(p.locator('.enter-btn')).to_have_count(20)
        p.locator('.ant-pagination-next').click()
        expect(p.locator('.ticket-id').first).to_have_text('10003_test-0020')
        for width in (320, 768, 1101, 1241, 1440, 2560):
            p.set_viewport_size(dict(width=width, height=860))
            expect(p.locator('.enter-btn').first).to_be_visible()
            self.assertTrue(p.locator('.ant-table-content').evaluate('el=>el.scrollWidth<=el.clientWidth+1'), width)

    def test_long_ticket_in_narrow_drawer(self):
        p = self.page
        p.set_viewport_size(dict(width=320, height=812))
        link = 'https://example.com/players/IMG_20250914_183022_HDR_portrait_edited_edited.HEIC?tab=details'
        data = dict(TICKET, title=(('充值异常，相关附件如下 '+link)*2)[:200], description=link)
        p.route('**/ticket/admin/TK-123456', lambda r: r.fulfill(json=data))
        p.goto(BASE+'/admin/tickets')
        p.locator('.ticket-link').click()
        expect(p.locator('.detail-text')).to_contain_text(link)
        for selector in ('.ant-drawer-header', '.ant-drawer-body'):
            self.assertTrue(p.locator(selector).evaluate('el=>el.scrollWidth<=el.clientWidth+1'))

    def test_long_player_name(self):
        p = self.page
        name = '👩🏽‍💻 Priya Wiśniewska-Kowalczyk'
        player = dict(PLAYER, nickname=name)
        p.route('**/demo/players', lambda r: r.fulfill(json=[player]))
        p.route('**/demo/login', lambda r: r.fulfill(json=dict(token='local', player=player)))
        self.open_chat()
        expect(p.locator('.initial')).to_have_text('👩🏽‍💻')
        p.set_viewport_size(dict(width=320, height=860))
        box = p.locator('.topbar-end > a').first.bounding_box()
        self.assertLessEqual(box['x']+box['width'], 320)
        self.assertTrue(p.locator('.topbar-end').evaluate('el=>el.scrollWidth<=el.clientWidth+1'))

    def test_escape_focus(self):
        p = self.page
        self.open_chat()
        for path, selector, width in (('/chat', '.convo-actions .btn', 1440),
                                      ('/tickets', '.ticket-card', 390),
                                      ('/admin', '.enter-btn', 1440),
                                      ('/admin/tickets', '.ticket-link', 1440)):
            with self.subTest(path=path):
                p.set_viewport_size(dict(width=width, height=850))
                p.goto(BASE+path)
                trigger = p.locator(selector).first
                trigger.click()
                expect(p.locator('.ant-drawer-open')).to_be_visible()
                p.wait_for_timeout(100)
                p.keyboard.press('Escape')
                expect(trigger).to_be_focused()

    def test_slow_history(self):
        held = []
        p = self.page
        p.route('**/human/history/*', lambda r: held.append(r))
        self.join()
        p.wait_for_timeout(3350)
        for request in held:
            request.fulfill(json=dict(messages=[dict(role='user', content='到账时间')]))
        self.assertEqual(len(held), 1)
        expect(p.locator('.chat-bubble')).to_have_text('到账时间')

    def test_partial_trace(self):
        p = self.page
        chat = self.open_chat()
        p.route('**/chat/stream', lambda r: r.fulfill(content_type='text/event-stream',
                body='data: {"type":"done","response":"已核实","metadata":{"execution_trace":{}}}\n\n'))
        chat.fill('核实充值')
        chat.press('Enter')
        expect(p.locator('.msg-text').last).to_have_text('已核实')
        expect(p.locator('.trace-panel')).to_be_visible()

    def test_missing_page(self):
        p = self.page
        p.goto(BASE+'/chat/not-found')
        p.get_by_role('link', name='返回客服对话').click()
        expect(p.locator('#chat-input')).to_be_visible()

    def test_recharge_precision(self):
        p = self.page
        players = [dict(PLAYER, recharge_total=1280.90), dict(PLAYER, uid='10004', recharge_total=0)]
        p.route('**/demo/players', lambda r: r.fulfill(json=players))
        p.goto(BASE+'/accounts')
        amounts = p.locator('.persona-stats > div:last-child dd')
        expect(amounts).to_have_text(['¥1280.90', '¥0'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
