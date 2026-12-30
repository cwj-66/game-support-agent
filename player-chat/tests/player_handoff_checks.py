"""Run with python -X utf8 tests/player_handoff_checks.py against a local player-chat preview.

Set PLAYER_CHAT_URL to override the preview address. Every API request is intercepted.
"""
from datetime import datetime, timedelta, timezone
import json
import os
import unittest

from playwright.sync_api import expect, sync_playwright


BASE = os.environ.get('PLAYER_CHAT_URL', 'http://127.0.0.1:5174').rstrip('/')
PLAYERS = [
    dict(uid='10003', nickname='玩家3', status='normal', server_id='s2'),
    dict(uid='10001', nickname='玩家1', status='normal', server_id='s1'),
]
QUESTION = '订单编号与充值记录不一致'
JOINED = '【系统提示】人工客服已接入'
CLOSED = '【系统提示】本次接待已结束'
HANDOFF = 'handoff-001'


def reply(index, content, system=False):
    return dict(id=str(index), role='assistant', content=content, is_human=True, is_system=system)


def stream(route, **data):
    event = json.dumps(dict(type='done', **data), ensure_ascii=False)
    route.fulfill(content_type='text/event-stream', body=f'data: {event}\n\n')


class PlayerChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(channel='msedge', headless=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.page = self.browser.new_page(locale='zh-CN', viewport=dict(width=1400, height=880),
                                          reduced_motion='reduce')
        self.page.set_default_timeout(10000)
        self.errors = []
        self.posts = []
        self.history = []
        self.history_requests = 0
        self.status = dict(status='pending', human_active=True, joined=False,
                           handoff_id=HANDOFF, idle_deadline=None)
        self.page.on('pageerror', lambda exc: self.errors.append(str(exc)))
        self.page.on('request', self.record_post)
        self.page.route('**/preview.js', lambda r: r.fulfill(content_type='text/javascript', body=''))
        self.page.route('**/api/v1/**', self.fixture)
        self.chat = self.page.locator('#chat-input')
        self.issue = self.page.locator('#handoff-question')
        self.state = self.page.locator('.convo-state')
        self.trigger = self.page.locator('.human-request')

    def tearDown(self):
        self.page.close()
        self.assertEqual(self.errors, [])

    def record_post(self, request):
        if request.method == 'POST' and '/api/v1/' in request.url:
            self.posts.append((request.url.split('/api/v1/')[-1], request.post_data_json))

    def requests(self, api):
        return [body for path, body in self.posts if path == api]

    def fixture(self, route):
        req = route.request
        path = req.url.split('/api/v1/')[-1].split('?')[0]
        if path == 'demo/players':
            return route.fulfill(json=PLAYERS)
        if path == 'demo/login':
            player = next(p for p in PLAYERS if p['uid'] == req.post_data_json['uid'])
            return route.fulfill(json=dict(player=player, token='test-' + player['uid']))
        if path in ('chat/human-request', 'chat/human-confirm'):
            return route.fulfill(json=dict(status='entered', handoff_id=HANDOFF))
        if path == 'chat/stream':
            return stream(route, status='human_chat', metadata=dict(human_mode=True, handoff_id=HANDOFF))
        if path.startswith('chat/reply/'):
            last_id = self.history[-1]['id'] if self.history else None
            return route.fulfill(json=dict(self.status, latest_message_id=last_id))
        if path.startswith('chat/history/'):
            self.history_requests += 1
            return route.fulfill(json=dict(messages=self.history, human_active=self.status['human_active']))
        if path == 'chat/end':
            self.status.update(human_active=False)
            return route.fulfill(json=dict(status='ended'))
        self.errors.append('Unexpected API call ' + path)
        return route.abort()

    def button(self, name):
        return self.page.get_by_role('button', name=name, exact=True)

    def open(self):
        self.page.goto(BASE + '/accounts')
        self.page.locator('.account-enter').last.click()
        expect(self.chat).to_be_visible()

    def send(self, question=QUESTION):
        self.chat.fill(question)
        self.chat.press('Enter')

    def transfer(self):
        self.chat.fill(QUESTION)
        self.trigger.click()
        expect(self.issue).to_have_value(QUESTION)
        self.button('确认转接').click()
        expect(self.state).to_have_text('等待接入')

    def poll(self):
        self.page.evaluate("window.dispatchEvent(new Event('focus'))")

    def test_busy_agent_does_not_claim_success_or_automatically_resend(self):
        self.page.route('**/api/v1/chat/stream', lambda r: stream(
            r, response='智能客服暂时繁忙', metadata={'reply_generation': {'mode': 'service_unavailable'},
                                               'execution_trace': {'stages': [], 'tools': []}}))
        self.open()
        self.send()
        expect(self.page.locator('.trace-panel [role="status"]')).to_have_text('未完成')
        expect(self.button('没解决')).to_have_count(0)
        self.chat.fill('另一个未发送的问题')
        expect(self.button('重新提问')).to_be_disabled()
        self.chat.fill('')
        self.button('重新提问').click()
        expect(self.chat).to_have_value(QUESTION)
        expect(self.chat).to_be_focused()
        self.assertEqual(len(self.requests('chat/stream')), 1)
        expect(self.trigger).to_be_enabled()

    def test_expiry_never_signs_in_another_player(self):
        self.open()
        self.page.route('**/chat/stream', lambda r: r.fulfill(status=401, json=dict(detail='登录已过期')))
        self.send()
        expect(self.page.locator('.account-notice')).to_contain_text('登录已过期')
        expect(self.page.locator('.account-pill')).to_have_count(0)
        self.assertIsNone(self.page.evaluate("sessionStorage.getItem('gsa_player_profile')"))
        self.assertIsNone(self.page.evaluate("sessionStorage.getItem('demo-chat:10001')"))
        self.assertEqual([b['uid'] for b in self.requests('demo/login')], ['10001'])
        self.page.locator('.account-enter').last.click()
        expect(self.chat).to_be_visible()
        expect(self.page.locator('.msg-bubble')).to_have_count(0)
        self.button('退出当前账号').click()
        expect(self.page.locator('.account-enter').first).to_be_visible()
        self.assertEqual([b['uid'] for b in self.requests('demo/login')], ['10001', '10001'])

    def test_mobile_confirm_draft_and_keyboard_focus(self):
        self.page.set_viewport_size(dict(width=320, height=780))
        self.open()
        self.chat.fill(QUESTION)
        self.trigger.click()
        expect(self.issue).to_be_focused()
        expect(self.issue).to_have_value(QUESTION)
        self.issue.fill('   ')
        expect(self.button('确认转接')).to_be_disabled()
        self.issue.fill('🐱' * 2001)
        expect(self.page.locator('#handoff-error')).to_contain_text('删减 1 个字符')
        expect(self.button('确认转接')).to_be_disabled()
        self.issue.fill('🐱' * 2000)
        expect(self.button('确认转接')).to_be_enabled()
        self.page.keyboard.press('Escape')
        expect(self.trigger).to_be_focused()
        expect(self.chat).to_have_value(QUESTION)
        self.assertEqual(self.requests('chat/human-request'), [])
        self.transfer()
        expect(self.chat).to_be_focused()
        request, = self.requests('chat/human-request')
        self.assertEqual(request['message'], QUESTION)
        self.assertTrue(request['client_request_id'])
        self.assertEqual(self.requests('chat/stream'), [])
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])
        self.assertTrue(self.page.locator('.convo-head').evaluate('e=>e.scrollWidth <= e.clientWidth+1'))

    def test_retry_transfer_and_no_duplicate_after_reload(self):
        self.open()
        fail = lambda r: r.abort()
        self.page.route('**/chat/human-request', fail)
        self.trigger.click()
        self.issue.fill(QUESTION)
        self.button('确认转接').click()
        expect(self.page.locator('#handoff-error')).to_contain_text('重试')
        self.page.unroute('**/chat/human-request', fail)
        self.button('确认转接').click()
        expect(self.state).to_have_text('等待接入')
        self.page.reload()
        expect(self.state).to_have_text('等待接入')
        first, second = self.requests('chat/human-request')
        self.assertEqual(first, second)
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])

    def test_pending_transfer_resumes_without_reposting(self):
        self.open()
        held = []
        self.page.route('**/chat/human-request', lambda r: held.append(r))
        self.trigger.click()
        self.issue.fill(QUESTION)
        self.button('确认转接').click()
        expect(self.button('正在转接…')).to_be_disabled()
        self.page.wait_for_function("JSON.parse(sessionStorage['demo-chat:10001']).pendingTransfer?.text")
        self.page.reload()
        held[0].abort()
        expect(self.state).to_have_text('等待接入')
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])
        self.assertEqual(len(self.requests('chat/human-request')), 1)

    def test_identity_not_text_controls_notices_and_final_replies(self):
        self.open()
        self.transfer()
        self.history.extend([reply(1, JOINED, True), reply(2, CLOSED), reply(3, '请稍等'), reply(4, '请稍等')])
        self.status.update(joined=True, idle_deadline=(datetime.now(timezone.utc) + timedelta(seconds=55)).isoformat())
        self.poll()
        expect(self.state).to_have_text('已接入')
        expect(self.page.locator('.handoff-deadline')).to_be_visible()
        expect(self.page.locator('.msg-human .msg-text')).to_have_text([CLOSED, '请稍等', '请稍等'])
        self.page.reload()
        expect(self.page.locator('.handoff-deadline')).to_be_visible()
        expect(self.page.locator('.msg-human .msg-text')).to_have_text([CLOSED, '请稍等', '请稍等'])
        fail = lambda r: r.fulfill(status=503)
        self.page.route('**/chat/history/*', fail)
        self.status.update(human_active=False)
        self.history.extend([reply(5, '核对完成'), reply(6, CLOSED, True)])
        self.poll()
        expect(self.state).to_have_text('正在重连')
        self.page.unroute('**/chat/history/*', fail)
        self.poll()
        expect(self.state).to_have_text('已结束')
        expect(self.page.locator('.msg-human .msg-text')).to_have_text([CLOSED, '请稍等', '请稍等', '核对完成'])
        expect(self.page.locator('.msg-notice')).to_have_text(['人工客服已接入', '本次接待已结束'])

    def test_identifiers_are_preserved_in_replies_and_clipboard(self):
        self.open()
        self.page.evaluate("navigator.clipboard.writeText = async value => { window.copied = value }")
        masked = '手机号 138****5555，订单编号 AB**12'
        answer = '**核对结果** ' + masked
        self.page.route('**/chat/stream', lambda r: stream(r, response=answer))
        self.send(masked)
        expect(self.page.locator('.msg-bubble')).to_have_text(masked)
        expect(self.page.locator('.msg-text')).to_have_text('核对结果 ' + masked)
        expect(self.page.locator('.msg-text strong')).to_have_text('核对结果')
        self.page.locator('.msg-agent .copy-reply').click()
        self.assertEqual(self.page.evaluate('window.copied'), answer)
        self.transfer()
        staff_answer = '**请确认** ' + masked
        self.history.extend([reply(1, JOINED, True), reply(2, staff_answer)])
        self.status.update(joined=True)
        self.poll()
        expect(self.page.locator('.msg-human .msg-text')).to_have_text(staff_answer)
        self.page.locator('.msg-human .copy-reply').click()
        self.assertEqual(self.page.evaluate('window.copied'), staff_answer)

    def test_closed_handoff_never_resends_to_ai(self):
        self.open()
        self.transfer()
        def closed(route):
            self.status.update(human_active=False)
            self.history.extend([reply(1, '处理好了'), reply(2, CLOSED, True)])
            route.fulfill(status=409, json=dict(error_code='human_closed', message='接待已结束'))
        self.page.route('**/chat/stream', closed)
        self.send('补充信息')
        expect(self.state).to_have_text('已结束')
        expect(self.page.locator('.msg-human .msg-text')).to_have_text(['处理好了'])
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])
        expect(self.chat).to_have_value('补充信息')
        sent, = self.requests('chat/stream')
        self.assertEqual((sent['human_mode'], sent['handoff_id']), (True, HANDOFF))
        self.button('开始新对话').click()
        expect(self.chat).to_have_value('补充信息')
        expect(self.chat).to_be_enabled()
        self.assertEqual(len(self.requests('chat/stream')), 1)
        expect(self.page.locator('.msg-human, .msg-notice, .msg-bubble')).to_have_count(0)
        self.page.route('**/chat/stream', lambda r: stream(r, response=QUESTION))
        self.send('新对话')
        expect(self.page.locator('.msg-text')).to_have_text([QUESTION])
        new = self.requests('chat/stream')[-1]
        self.assertNotEqual(sent['session_id'], new['session_id'])
        self.assertNotIn('handoff_id', new)
        self.assertNotIn('human_mode', new)

    def test_unchanged_history_is_not_downloaded_but_closure_is_confirmed(self):
        self.open()
        self.history.append(reply(1, JOINED, True))
        self.status.update(joined=True)
        self.trigger.click()
        self.issue.fill(QUESTION)
        self.button('确认转接').click()
        expect(self.state).to_have_text('已接入')
        seen = self.history_requests
        self.status.update(idle_deadline=(datetime.now(timezone.utc) + timedelta(seconds=55)).isoformat())
        self.poll()
        expect(self.page.locator('.handoff-deadline')).to_be_visible()
        self.assertEqual(self.history_requests, seen)
        self.status.update(human_active=False)
        self.poll()
        expect(self.state).to_have_text('已结束')
        self.assertEqual(self.history_requests, seen + 1)

    def test_existing_handoff_keeps_unsent_text_and_targets_the_current_agent(self):
        self.open()
        self.page.route('**/chat/human-request', lambda r: r.fulfill(
            status=409, json=dict(error_code='human_active')))
        self.status.update(joined=True)
        self.history.append(reply(1, JOINED, True))
        self.trigger.click()
        self.issue.fill(QUESTION)
        self.button('确认转接').click()
        expect(self.state).to_have_text('已接入')
        expect(self.chat).to_have_value(QUESTION)
        self.assertFalse(self.requests('chat/stream'))
        self.chat.press('Enter')
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])
        expect(self.page.locator('.composer-send')).to_have_attribute('aria-label', '发送')
        sent, = self.requests('chat/stream')
        self.assertEqual((sent['message'], sent['human_mode'], sent['handoff_id']), (QUESTION, True, HANDOFF))

    def test_switching_accounts_isolates_handoff_and_drafts(self):
        self.open()
        self.transfer()
        self.chat.fill('第一个玩家的草稿')
        self.page.locator('.topnav a').last.click()
        self.page.locator('.account-enter').first.click()
        expect(self.page.locator('.account-pill-text')).to_contain_text('10003')
        expect(self.chat).to_have_value('')
        expect(self.trigger).to_be_visible()
        expect(self.page.locator('.msg-bubble')).to_have_count(0)
        self.chat.fill('第二个玩家的草稿')
        self.status.update(joined=True)
        self.history.extend([reply(1, JOINED, True), reply(2, '请核对充值记录')])
        self.page.locator('.topnav a').last.click()
        self.page.locator('.account-enter').last.click()
        expect(self.state).to_have_text('已接入')
        expect(self.chat).to_have_value('第一个玩家的草稿')
        expect(self.page.locator('.msg-human .msg-text')).to_have_text(['请核对充值记录'])
        self.assertEqual(len(self.requests('chat/human-request')), 1)

    def test_late_feedback_expiry_does_not_sign_out_the_new_player(self):
        self.open()
        held = []
        self.page.route('**/chat/stream', lambda r: stream(r, response='请核对支付流水号',
                        metadata=dict(reply_generation=dict(mode='grounded_llm'))))
        self.page.route('**/chat/feedback', lambda r: held.append(r))
        self.send()
        self.button('没解决').click()
        expect(self.chat).to_be_disabled()
        self.page.locator('.topnav a').last.click()
        self.page.locator('.account-enter').first.click()
        expect(self.page.locator('.account-pill-text')).to_contain_text('10003')
        held[0].fulfill(status=401)
        expect(self.chat).to_be_enabled()
        self.page.wait_for_load_state('networkidle')
        expect(self.page.locator('.account-pill-text')).to_contain_text('10003')
        self.assertEqual([b['uid'] for b in self.requests('demo/login')], ['10001', '10003'])

    def test_unsolved_confirmation_is_serialized_and_uses_offer_id(self):
        self.open()
        held = []
        self.page.route('**/chat/stream', lambda r: stream(r, response='请核对支付流水号',
                        metadata=dict(reply_generation=dict(mode='grounded_llm'))))
        self.page.route('**/chat/feedback', lambda r: held.append(r))
        self.send()
        self.button('没解决').click()
        expect(self.chat).to_be_disabled()
        expect(self.button('结束对话')).to_be_disabled()
        held[0].fulfill(json=dict(human_offer=dict(offer_id=HANDOFF, summary=QUESTION)))
        expect(self.page.locator('.offer-summary')).to_have_text(QUESTION)
        self.button('转接人工').click()
        expect(self.state).to_have_text('等待接入')
        request, = self.requests('chat/human-confirm')
        self.assertEqual((request['offer_id'], request['confirmed']), (HANDOFF, True))
        self.history.extend([reply(1, '最后一条答复'), reply(2, CLOSED, True)])
        self.button('结束对话').click()
        expect(self.state).to_have_text('已结束')
        expect(self.page.locator('.msg-human .msg-text')).to_have_text(['最后一条答复'])
        end, = self.requests('chat/end')
        self.assertEqual(end['handoff_id'], HANDOFF)

    def test_retry_interrupted_answer_after_reload(self):
        self.open()
        interrupted = lambda r: r.fulfill(content_type='text/event-stream',
                                         body='data: {"type":"delta","text":"已核对部分记录"}\n\n')
        self.page.route('**/chat/stream', interrupted)
        self.send()
        expect(self.page.locator('.msg-text').last).to_contain_text('连接中断')
        self.page.reload()
        expect(self.chat).to_have_value(QUESTION)
        self.page.route('**/chat/stream', lambda r: stream(r, response='补齐回复'))
        self.chat.press('Enter')
        expect(self.page.locator('.msg-text').last).to_have_text('补齐回复')
        first, second = self.requests('chat/stream')
        self.assertEqual(first, second)
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])

    def test_reload_during_send_reuses_request_id_and_one_bubble(self):
        self.open()
        held = []
        self.page.route('**/chat/stream', lambda r: held.append(r))
        self.send()
        self.page.wait_for_function("JSON.parse(sessionStorage['demo-chat:10001']).pendingReply")
        self.page.reload()
        held[0].abort()
        expect(self.chat).to_have_value(QUESTION)
        expect(self.page.locator('.msg-text').last).to_contain_text('中断')
        self.page.route('**/chat/stream', lambda r: stream(r, response='恢复完成'))
        self.chat.press('Enter')
        expect(self.page.locator('.msg-text')).to_have_text(['恢复完成'])
        first, second = self.requests('chat/stream')
        self.assertEqual(first, second)
        expect(self.page.locator('.msg-bubble')).to_have_text([QUESTION])

    def test_ticket_retry_reuses_key_and_expiry_returns_to_account_picker(self):
        self.open()
        self.page.route('**/chat/stream', lambda r: stream(r, response='要创建工单吗？',
                        ticket_offer=dict(offer_id='offer-ticket', summary=QUESTION)))
        self.page.route('**/chat/ticket-confirm', lambda r: r.fulfill(json=dict(status='failed')))
        self.send()
        expect(self.page.locator('.offer-summary')).to_have_text(QUESTION)
        self.button('创建工单').click()
        expect(self.page.locator('.msg-text').last).to_contain_text('没有创建成功')
        self.page.route('**/chat/ticket-confirm', lambda r: r.fulfill(json=dict(status='created', ticket_id='TK-123456')))
        self.button('创建工单').click()
        expect(self.page.locator('.ticket-copy')).to_have_text('TK-123456')
        first, second = self.requests('chat/ticket-confirm')
        self.assertEqual(first['offer_id'], 'offer-ticket')
        self.assertEqual(first, second)
        self.page.route('**/ticket/list?*', lambda r: r.fulfill(json=dict(
            tickets=[dict(ticket_id='TK-123456', title='核对支付', status='pending', priority='P1')], total=1)))
        self.page.route('**/ticket/TK-123456', lambda r: r.fulfill(status=401))
        self.page.locator('.topnav a').nth(1).click()
        self.page.locator('.ticket-card').click()
        expect(self.page.locator('.account-notice')).to_contain_text('登录已过期')
        self.assertEqual(len(self.requests('demo/login')), 1)

    def test_ticket_text_is_preserved_and_removed_ticket_is_no_longer_displayed(self):
        self.open()
        rows = [dict(ticket_id='TK-123456', title=QUESTION, status='processing', priority='P1',
                     description='订单编号 313', agent_reply='已收到订单编号 313')]
        self.page.route('**/ticket/list?*', lambda r: r.fulfill(json=dict(tickets=rows, total=len(rows))))
        self.page.route('**/ticket/TK-123456', lambda r: r.fulfill(status=404))
        self.page.locator('.topnav a').nth(1).click()
        expect(self.page.locator('.request-title h2')).to_have_text(QUESTION)
        expect(self.page.locator('.request-progress p')).to_have_text(['订单编号 313', '已收到订单编号 313'])
        rows.clear()
        self.page.locator('.ticket-card').click()
        expect(self.page.locator('.tickets-empty')).to_be_visible()
        expect(self.page.locator('.ticket-reader')).to_have_count(0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
