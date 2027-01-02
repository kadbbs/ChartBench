# Pulse 本机 AI 接口

桌面主窗口打开「AI 接入」，开启本机服务。默认关闭，仅监听 127.0.0.1 随机端口。给每个本机程序创建独立授权，复制令牌到可信客户端的密钥设置。不要把令牌交给模型或提交到仓库。复制会写入系统剪贴板，请注意剪贴板同步与历史记录。

- 行情与指标可在未登录时使用，当前桌面数据源为 Bitget 现货和 USDT 永续。市场行情独立于模拟盘账户。
- 账户与持仓提供余额、当前持仓、普通挂单和杠杆。复盘单独授权，包含历史成交和 USDT 流水。私有查询使用桌面当前连接的 Bitget 账户，需有相应读取权限。切换或断开账户会撤销包含私有权限的整个令牌。
- 每个授权有效期为 15 分钟、1 小时或 4 小时，可随时撤销。关闭面板不停止服务，停用服务或退出客户端使全部授权失效。重新启动后需要更新地址与令牌。
- 拒绝浏览器来源、无令牌和未授权的调用。没有下单、改杠杆、读取密钥或任意转发交易所请求的接口。接入的本机程序仍可能将查询结果发送给外部模型，请按需授权。

## 连接 MCP 客户端

1. 桌面主窗口打开「AI 接入」，点「开启本机服务」。首次建议只勾选「行情与指标」。
2. 填写名称和有效期，点「创建授权」，再点「复制 MCP 配置」。如果客户端使用 mcpServers JSON 配置，将其中的 pulse 项合并到已有配置里。配置中含本机访问令牌，应按密钥保管。
3. 如果客户端使用独立表单，选择 Streamable HTTP，填写面板中的完整地址（含 /mcp），并在请求头 Authorization 中设置 Bearer 加一个空格和「复制令牌」得到的值。如果客户端提供独立 Bearer Token 输入框，仅填令牌。
4. 保持 Pulse 运行，在客户端刷新工具列表。可以先问「请使用 Pulse 查询 BTCUSDT 永续的 1m、5m、15m 和 1H 最新 K 线和默认指标，并说明数据时间」。只授权行情时应能发现 8 个工具，全选时共 26 个。

![Pulse 主窗口的 AI 接入面板](pulse-ai.png)

服务采用无状态 Streamable HTTP，请求逐次校验授权。适合与 Pulse 在同一台电脑运行、支持自定义认证头的 MCP 客户端。远程云端客户端无法直接连接本机回环地址。当前不提供模型托管、后台自动唤醒或持续行情推送。

## 图表操作

「图表操作」和「图格截图」分别授权，默认均未勾选，无需登录交易账户。旧令牌不会自动获得新权限。创建授权并复制配置后，关闭 AI 接入面板再发出图表指令。需要分析行情时一并勾选「行情与指标」。

> 打开一个副屏，用四宫格显示 BTCUSDT 永续的 1m、5m、15m 和 1H。在第 2 格显示 EMA 21，标出最近 20 根已收盘 K 线的最高和最低价。不要改变主窗口。

1. 通过 chart.list 查询窗口编号，0 为主窗口。chart.new_window 新建观察窗口，最多 8 个副屏。窗口创建后可能仍在加载，等待 chart.state 可用再操作。
2. 使用 chart.state 读取布局和每格的品种、周期、指标、AI 绘图及就绪状态。window 省略时为主窗口，pane 从 1 开始，省略时为当前图格。chart.set_layout 支持 one、pair、stack、three、quad。可同时传入 panes 按图格顺序指定完整品种和周期。
3. chart.open 更改品种，可附带 frame。chart.set_timeframe 只改周期。AI 指令只改指定图格，不向联动组广播。主窗口当前图格切换品种会同步改变下单面板品种，请下单前核对。交易处理中、手动画图或编辑输入框、打开对话框时，图表修改可能返回 CHART_BUSY。
4. chart.set_indicator 接受 key、enabled，以及可选的 params、colors（#RRGGBB 数组）和 width（1–4）。enabled 为 false 时隐藏指标。布局与指标沿用桌面端的本机保存设置。
5. chart.draw_line 用 price 绘制水平线，或用 from 和 to 两个含 time、price 的点绘制线段。chart.draw_zone 用 low 和 high 标记区域，可同时指定 start、end。chart.add_marker 使用 time 和 price。时间均为 Unix 秒，支持自定义 label 和 color。绘图和清除都要提供当前 id 和 frame，如果返回 CHART_CHANGED，应重新检查目标。
6. AI 绘图按窗口、图格、品种和周期隔离，保留至窗口关闭。图格左下角可隐藏或清除 AI 绘图，不影响手动画线。chart.set_layer 更改 visible，chart.clear_drawings 删除当前图层全部标记或按 drawingId 删一条。同一图层由各授权客户端共用。每个周期最多 40 条，每格共 200 条。
7. chart.screenshot 需要「图格截图」授权。仅导出已就绪的可见图格行情画布与 AI 图层，不含侧栏、弹窗及手绘 SVG。**截图可能显示订单、仓位价格线和历史成交标记，即使未授权账户查询。** MCP 返回 PNG 图片，HTTP 返回 data.png 的 Base64 字符串。

![AI 水平线、趋势线、区域与价格标记](ai-layer.png)

## HTTP

将面板中的地址去掉末尾的 /mcp 后设置为 PULSE_URL，令牌放入 PULSE_TOKEN 环境变量。可在终端运行以下命令。

```bash
curl -H "Authorization: Bearer $PULSE_TOKEN" "$PULSE_URL/v1/tools"
curl -H "Authorization: Bearer $PULSE_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"market.snapshot","arguments":{"id":"BITGET:PERP:BTCUSDT","frames":["1m","5m","15m","1H"]}}' \
  "$PULSE_URL/v1/call"
```

工具清单仅列出当前授权的名称、说明与 JSON Schema。调用响应包含 ok、requestId、时间 time（毫秒）、可选的账户环境 mode，以及 data 或 error。K 线时间为秒，最新 K 线可能未收盘。online 表示数据源连接状态，使用前仍应核对数据时间。没有行情时按需订阅，最多等待 8 秒。每个授权最多同时执行 3 个工具，每 10 秒最多接受 40 个请求。请求体上限 16 KiB。

| 权限 | 工具 |
| --- | --- |
| 行情 | market.list、market.ticker、market.depth、market.trades、market.candles、market.snapshot |
| 行情 | indicator.list、indicator.calculate |
| 账户 | account.balance、account.positions、account.orders、account.leverage |
| 复盘 | review.month |
| 图表 | chart.list、chart.state、chart.new_window、chart.set_layout、chart.open、chart.set_timeframe、chart.set_indicator |
| 图表 | chart.draw_line、chart.draw_zone、chart.add_marker、chart.set_layer、chart.clear_drawings |
| 截图 | chart.screenshot |

复盘传入 id 和 YYYY-MM 格式的 month，按 UTC+8 查询近 90 天内的数据。limit 为返回的各明细列表长度上限，最高 200。统计使用完整可查询区间。SOURCE_UNAVAILABLE 时检查桌面账户权限、月份和行情连接。DATA_NOT_READY 表示未取得行情。失效令牌需要重新授权。

## 内部边界

core/market.js 共享行情引擎和订阅，事件总线转发 market.quote、bar、snapshot、book、trade、status（均带 market. 前缀）。core/reads.js 注册只读能力。core/access.js 校验授权和严格参数，调用后再次检查授权。交易执行仍由主窗口独立控制。

面板显示本次启动最近 60 条授权、撤销和工具调用记录。桌面用户数据目录的 access.jsonl 保存时间、授权名称与编号、权限、环境、动作和结果状态，约 2 MB 轮换，保留一份 .old。不保存令牌、调用参数或查询结果。授权名称请勿填写敏感信息。
