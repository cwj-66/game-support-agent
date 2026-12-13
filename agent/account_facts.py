"""Presentation of typed business values; never produces a customer reply."""
from decimal import Decimal, InvalidOperation

STATUS_LABELS = {'normal': '正常', 'banned': '已封禁', 'recharge_abnormal': '充值异常',
                 'pending': '待处理', 'processing': '处理中', 'escalated': '已升级', 'resolved': '已解决',
                 'unknown': '暂未查到', 'not_found': '未找到', 'login_abnormal': '登录异常'}


def money_text(value):
    try:
        amount = Decimal(str(value))
        if not amount.is_finite():
            return '暂未提供'
        return f'{amount:,.0f}' if amount == amount.to_integral() else f'{amount:,.2f}'
    except (InvalidOperation, ValueError):
        return '暂未提供'

