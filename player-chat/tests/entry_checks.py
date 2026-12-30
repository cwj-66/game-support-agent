"""Exercise player entry with delayed responses and the browser's own time zone."""
import unittest
from playwright.sync_api import expect, sync_playwright
from ui_checks import BASE, PLAYER, TICKET


class EntryChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(channel="msedge")

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.p = self.browser.new_page(locale="zh-CN", timezone_id="Asia/Shanghai",
                                       viewport={"width": 375, "height": 740})
        self.errors = []
        self.p.on("pageerror", lambda e: self.errors.append(str(e)))
        self.p.route("**/api/v1/**", lambda r: r.abort())
        self.p.route("**/demo/players", lambda r: r.fulfill(json=[PLAYER]))
        self.p.route("**/demo/login", self.login)
        self.p.route("**/preview.js", lambda r: r.fulfill(content_type="text/javascript", body=""))
        self.attempts = 0

    def login(self, r):
        self.attempts += 1
        r.fulfill(json={"token": "local", "player": PLAYER})

    def tearDown(self):
        self.p.close()
        self.assertFalse(self.errors)

    def test_early_read_failure_does_not_redirect_to_accounts(self):
        self.p.add_init_script("""const players = Promise.reject(new TypeError('network'));
            players.catch(() => {}); window.__gsaBoot = {players};""")
        self.p.goto(BASE + "/")
        expect(self.p.locator("#chat-input")).to_be_editable()
        self.assertEqual(self.attempts, 1)

    def test_slow_success_does_not_change_the_selected_route(self):
        pending = []
        self.p.route("**/demo/login", lambda r: pending.append(r))
        with self.p.expect_request("**/demo/login"):
            self.p.goto(BASE + "/")
        self.p.wait_for_timeout(8350)
        self.assertEqual(len(pending), 1)
        expect(self.p).to_have_url(BASE + "/chat", timeout=500)
        self.login(pending[0])
        expect(self.p.locator("#chat-input")).to_be_editable()

    def test_mismatched_account_is_not_persisted(self):
        self.p.route("**/demo/login", lambda r: r.fulfill(
            json={"token": "unrelated", "player": dict(PLAYER, uid="10002")}))
        self.p.goto(BASE + "/")
        expect(self.p.get_by_role("alert")).to_have_text("暂时无法打开对话")
        self.assertIsNone(self.p.evaluate("sessionStorage.getItem('gsa_player_token')"))
        expect(self.p.locator("#chat-input")).to_have_count(0)
        self.p.get_by_role("link", name="选择测试账号").click()
        expect(self.p.locator(".account-enter")).to_be_enabled()

    def test_refused_prefetch_is_not_replayed(self):
        hits = []
        self.p.route("**/demo/players", lambda r: (hits.append(1), r.fulfill(json=[PLAYER])))
        self.p.add_init_script("""const error = new Error('rate limit'); error.noRetry = true;
            const players = Promise.reject(error);
            players.catch(() => {}); window.__gsaBoot = {players};""")
        self.p.goto(BASE + "/")
        expect(self.p.get_by_role("button", name="重新连接")).to_be_visible()
        self.assertEqual((hits, self.attempts), ([], 0))

    def test_failed_login_offers_an_explicit_retry_without_automatic_duplicate(self):
        def once(r):
            self.attempts += 1
            r.fulfill(status=503, json={"detail": "temporary"})
        self.p.route("**/demo/login", once, times=1)
        self.p.goto(BASE + "/")
        retry = self.p.get_by_role("button", name="重新连接", exact=True)
        expect(retry).to_be_visible()
        self.assertEqual(self.attempts, 1)
        self.assertTrue(self.p.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        retry.click()
        expect(self.p.locator("#chat-input")).to_be_editable()
        self.assertEqual(self.attempts, 2)

    def test_switching_page_cancels_a_late_auto_login(self):
        pending = []
        self.p.route("**/demo/login", lambda r: pending.append(r))
        with self.p.expect_request("**/demo/login"):
            self.p.goto(BASE + "/")
        self.p.locator(".topnav a").last.click()
        expect(self.p.locator(".account-enter")).to_be_enabled()
        self.login(pending[0])
        self.p.wait_for_timeout(300)
        expect(self.p).to_have_url(BASE + "/accounts")
        expect(self.p.locator(".account-pill-text")).to_have_count(0)

    def test_ticket_time_crosses_midnight_in_shanghai(self):
        ticket = dict(TICKET, created_at="2026-12-27T16:03:00+00:00")
        self.p.route("**/ticket/list*", lambda r: r.fulfill(json={"tickets": [ticket], "total": 1}))
        self.p.route("**/ticket/TK-123456", lambda r: r.fulfill(json=ticket))
        self.p.goto(BASE + "/")
        expect(self.p.locator("#chat-input")).to_be_editable()
        self.p.locator(".topnav a").nth(1).click()
        expect(self.p.locator("time").first).to_contain_text("12-28 00:03")


if __name__ == "__main__":
    unittest.main()
