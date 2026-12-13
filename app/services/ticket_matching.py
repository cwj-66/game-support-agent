"""Conservative matching of unresolved issues; separate orders stay separate."""
import re


def issue_key(category: str | None, text: str) -> str:
    if any(word in text for word in ('退款', 'refund')):
        return 'payment:refund'
    if any(word in text for word in ('重复扣', '多扣')):
        return 'payment:duplicate'
    if category == 'payment' or any(word in text for word in ('充值', '支付', '扣款')):
        return 'payment:recharge'
    if category == 'account_ban' or any(word in text for word in ('封禁', '封号', '解封')):
        return 'account:ban'
    return category or 'other'


def same_issue(ticket, category: str | None, description: str) -> bool:
    if ticket.status == 'resolved':
        return False
    existing = ticket.title + ' ' + ticket.description
    # Generated titles can contain alternatives (充值/退款问题); use the actual report.
    left, right = issue_key(ticket.category, ticket.description or ticket.title), issue_key(category, description)
    if left != right:
        return False
    # An explicit different order or payment amount must not be collapsed.
    for pattern in (r'(?:订单|单号)[号编号：: #]*([A-Za-z0-9-]{6,})', r'(\d+(?:\.\d+)?)\s*元'):
        a, b = set(re.findall(pattern, existing)), set(re.findall(pattern, description))
        if a and b and a.isdisjoint(b):
            return False
    if left.startswith(('payment:', 'account:')):
        return True
    normalized = lambda value: re.sub(r'\W+', '', value).lower()
    a, b = normalized(existing), normalized(description)
    if not b:
        return False
    if len(b) >= 4 and b in a:
        return True
    aa, bb = {a[i:i+2] for i in range(len(a)-1)}, {b[i:i+2] for i in range(len(b)-1)}
    return bool(aa and bb) and len(aa & bb) / len(aa | bb) >= 0.35
