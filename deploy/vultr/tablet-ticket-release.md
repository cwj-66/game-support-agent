# 工单与移动端修复

线上演示按已验证的 `gsa_demo_access.vid` 隔离工单。每个访客首次访问时从
`app/services/demo_ticket_seeds.json` 创建独立初始数据，后续变更持久化于
`/app/data/demo-tickets.sqlite3`（宿主机 compose 的 `./data` 挂载）。同一访客切换玩家时仍按玩家 UID 过滤。
清除访客 Cookie 或换浏览器后会得到新演示环境；其他访客不能读取新建工单。
旧 MySQL 记录保留，但因没有访客归属，不复制历史演示操作到新访客。
非访客演示模式仍使用原 MySQL 存储。

弹出建单确认前核对未完成工单；确认提交时在 SQLite 事务内再次检查，避免并发重复创建。
重复反馈将原工单设为 P0 并增加催办次数。不同订单、金额或退款与充值问题分别处理。
匹配为规则判断，依赖问题描述，不是任意自然语言的语义等价保证。

手机和平板宽度不超过 1200px 时聊天和执行记录统一使用文档滚动。
确认按钮至少 112×48px，手机工单使用卡片。

`fix-api-auth.py` 对现有 HTTPS 配置做定点修改，API 由应用签名 Cookie 和玩家 JWT 校验，
不再依赖作品集进程内的登录会话。过期返回 JSON 401，避免 303 登录 HTML 被误报为网络异常。
此脚本用于已有作品集集成配置，不要用旧 HTTP 初始化模板覆盖 HTTPS 配置。

验收：`pytest tests`；构建前端后运行 `scripts/check-tablet-tickets.cjs`（需 Playwright/Edge，脚本内路径适配本机）；
容器内设置 `PYTHONPATH=/app` 后运行 `check-tablet-tickets.py`，验收公网接口和一次真实模型建单流程。
验收脚本只删除自己生成的临时访客数据。
