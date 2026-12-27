// Older preview sessions and shared queue descriptions retain the previous terminology.
export function displayText(value) {
  return typeof value === 'string' ? value
    .replaceAll('账号、订单和工单进度', '账号和工单进度')
    .replaceAll('充值与订单查询', '充值到账指引')
    .replaceAll('订单编号', '支付流水号')
    .replaceAll('支付订单', '支付记录')
    .replaceAll('订单记录', '充值记录')
    .replaceAll('查到你的月卡订单已支付', '月卡充值记录显示支付成功')
    .replaceAll('充值订单', '充值记录')
    .replace(/订单(?!号)/g, '充值记录') : value
}
