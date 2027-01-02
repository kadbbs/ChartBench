# Pulse 行情终端

[独立桌面交易客户端](desktop/README.md) 支持 Windows、macOS 和 Linux，运行 `npm run desktop` 启动。支持 Bitget 统一账户的模拟盘和实盘下单、查单与撤单。

## Web 行情展示

Node.js 22.12+，需要能访问所选交易所的公开 REST 和 WebSocket。网页只展示行情，无需 API Key。

```bash
npm ci
npm start
```

打开 http://127.0.0.1:3000 。默认仅监听回环地址，可通过 HOST 和 PORT 修改。前端文件随启动构建，静态资源在进程启动时读入并预压缩，改动后重新启动。生产环境可在构建后直接运行 node server.js。公网部署时需自行配置 HTTPS、WebSocket 反向代理、连接限额和访问控制。

## 市场和合约

左上角选择 Bitget 现货、Bitget USDT 永续、Binance 现货或 Binance USDT 永续。默认每个市场提供 12 个 USDT 交易对。切换市场保留币种和周期，浏览器记住最近查看的品种。搜索可跨市场选择品种，自选列表按市场过滤。永续合约单独展示标记价格和资金费率，不提供下单功能。

- Bitget 现货与 USDT 永续分别使用 spot 和 mix 行情接口。两类订阅按市场隔离。
- Binance 现货使用[公开行情专用接口](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md)，永续使用 fapi 历史接口和 [fstream 行情流](https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams)。买卖盘为五档快照，成交使用 aggTrade 聚合成交。
- 如果部署网络收到 Binance 历史请求 HTTP 451，当前进程停止请求该市场历史，页面提示限制，仅显示连接以来实际收到的实时 K 线。均线需积累足够样本，断线缺口无法自动补齐。恢复历史访问后请重启服务。
- 运行 `URL=http://127.0.0.1:3000 node test/markets.js` 在 Chromium 中验证四个市场。需要已运行的服务和可用的公开行情网络。

## 数据路径

1. market/bitget.js 和 market/binance.js 管理公共 WebSocket、订阅变更、心跳和断线退避。首次访问各市场时预热对应品种的小时线，供列表最近 48 根小时线的缩略图使用。其他周期首次打开才加载。日线按 UTC 0 点分界，界面显示 UTC+8。
2. market/engine.js 按交易对和周期共享历史及实时流。历史请求进行时缓存实时 K 线，收到快照后按时间合并。重连时重新订阅并补历史，失败按指数退避重试。除常驻点数线外，非小时的时间周期在最后一个浏览器离开 30 秒后释放。盘口和成交按需订阅。
3. market/indicators.js 在后端计算 MA7/25/99、MACD(12,26,9)、EMA、BOLL、RSI、KDJ、ATR、滚动 VWAP、单根涨幅、缩略图坐标和盘口累计深度。MACD 柱值为 2 × (DIF − DEA)，EMA 以首个收盘价初始化。同一根 K 线的修订以前一根已收盘状态为基准。24h 统计使用交易所字段。
4. gateway.js 将内存事件按来源、品种和周期路由给浏览器。行情到达即触发处理，微任务合并同批变化，每个订阅组共享序列化结果。发送缓冲超过 512 KiB 的慢连接会被断开，由浏览器重连取新快照。无行情定时查询或固定推送周期。心跳、订阅变更限速、缓存回收、失败重试和页面时钟独立运行。
5. server.js 提供 GET /config 和 WebSocket /stream?symbol=BITGET:SPOT:BTCUSDT&frame=1H。服务端以 JSON 发送 quotes、online、bars、patch、book 或 trades。浏览器发送纯文本 book 或 trades 切换明细。web/ 只连同源服务，收到数据后按需安排下一帧，合并同一时间戳的变化，首屏 setData，后续 update。

## K 线倒计时

网页和桌面端在每张图右侧最新价附近显示倒计时，最后 10 秒变为橙色。倒计时按最新 K 线的起始时间和周期计算，使用本机时钟，每秒更新文字。到期后等下一根 K 线到达再显示。跨休市时段的合约按固定周期估算，未校正交易所休市时间。

## 指标和模板

网页和桌面端在「技术指标」中勾选需要的指标，参数输入完成后移出焦点即可生效。点色块改色，线宽可选 1 至 4 像素。填入名称后点「保存」，在下拉框中直接载入。保存同名模板会更新已有配置。模板仅保存在当前浏览器或桌面应用本机。桌面端支持每张图独立配置。

| 指标 | 默认参数 | 计算方式 |
| --- | --- | --- |
| EMA | 20 | 收盘价指数平均，以首根收盘价初始化 |
| BOLL | 20, 2 | 收盘价简单平均 ± 2 倍总体标准差 |
| RSI | 14 | 涨跌幅度分别用 Wilder 平滑，完全持平时取 50 |
| KDJ | 9, 3, 3 | 周期最高最低价计算 RSV，K、D 从 50 开始平滑，J = 3K − 2D |
| ATR | 14 | 真实波幅的 Wilder 平滑 |
| VWAP | 30 | 最近 30 根的 (高 + 低 + 收) / 3 按成交量加权，滚动计算，窗口无量时留空 |

周期范围 1–500 根，BOLL 倍数 0.1–10。历史不足时部分指标会留空。新增指标默认关闭。页面仅向已有 WebSocket 发送计算参数，例如 `{"studies":{"ema":[20],"rsi":[14]}}`。同一品种、周期和参数的连接共享后端计算与序列化，最后一个订阅退出时释放自定义计算状态。样式保留在客户端。部署时一起更新服务端和网页资源。

### DKX + Hull Suite + UT Bot 与 STC

在网页或桌面端的「技术指标 → 内置指标」中分别勾选，展开指标下方设置即可调整。两项默认关闭，时间 K 线和点数 K 线均可用。

![组合主图和 STC 副图，使用模拟行情](docs/pulse-combined.png)

- **DKX + Hull Suite + UT Bot** 在主图绘制 DKX 的 D、K 线和交叉标签「买 / 卖」。D 使用 20 根加权价格，历史不足按原公式补零，K 使用 10 根 D 的均值。Hull 默认 HMA 55，可切换 THMA、EHMA，色带连接当前值与两根前的值。UT 默认灵敏度 1、ATR 周期 10，交叉时显示 Buy / Sell 并为信号 K 线着色。切换 Heikin Ashi 只将 UT 的价格源改为当前 K 线的 OHLC 均值。
- **[SHK] Schaff Trend Cycle（STC）** 使用所提供的 shayankm 脚本算法，默认周期 12、快慢线 26 和 50、平滑系数 0.5。上升为绿色，其余为红色，副图标出 25–75 区间。实时满足脚本的转折条件时，当前图表显示 6 秒 Red 或 Green 提示，每根最多一次。历史快照不补发提醒。未收盘时信号可能变化。

## 扩展行情源

在 `market/config.js` 的 sources() 数组中追加配置。加密市场按首次访问启动，各自独立共享订阅。每个来源拥有独立连接、状态和品种表，标识为 `venue:market:symbol`。例如 BITGET:SPOT:BTCUSDT。相同的原始代码可以出现在不同来源，组合标识必须唯一。网页通过 /config 读取精度、名称、计价单位、周期和可用通道，配置修改后重启服务。

内置的 JSONL 适配器可从 Node 可读流接入按时间排序的逐行 JSON。以下示例可保存到项目根目录的 example.js，通过 `node example.js < ticks.jsonl` 独立运行，无需启动 Web 服务。

```js
import { Engine } from './market/engine.js'
import { JsonLines } from './market/jsonl.js'

const engine = new Engine([])
engine.on('bar', (id, frame, bar) => console.log(id, frame, bar))
engine.register({
  venue: 'LOCAL', market: 'FX', label: '本地外汇',
  source: new JsonLines(process.stdin, ['1m']),
  products: [{symbol:'EURUSD', base:'EUR', quote:'USD', precision:5}]
})
```

ticks.jsonl 的两条示例记录如下。

```jsonl
{"symbol":"EURUSD","ts":1700000000000,"price":1.085,"size":2}
{"symbol":"EURUSD","ts":1700000001000,"price":1.086,"size":1}
```

### 适配器约定

- intervals 取 market/engine.js 中 seconds 的周期键。channels 可包含 book、trade。适配器只提供 Tick 时指定 tickOnly 为 true。
- connect(emit) 返回 (symbol, kind, enabled) 订阅控制函数。收到数据时调用 emit(kind, symbol, payload)。kind 为周期键、ticker、book 或 trade。通过 emit('online', null, boolean) 通知状态，重连成功时 emit('resync') 触发该源的历史补齐。
- ticker 至少包含 price 和 ts（Unix 毫秒），可提供 24h 的 high、low、change（百分数）和 volume（计价币成交额）。逐笔增量成交量用 size，缺省为 0。可选的异步 tickers(symbols) 返回附带 symbol 的快照数组。
- 原生 K 线以 {time, open, high, low, close, volume} 传入，time 用 Unix 秒。可选的异步 history(symbol, frame) 返回相同格式、按时间升序的数组。盘口含 asks 和 bids，按最优价在前排列 [price, size]。成交传入 {ts, price, size, buy, id} 数组。
- 引擎发出 instrument、status、tick、quote、bar、snapshot、book、trade 和 unavailable 内存事件。通过 engine.retain(id, kind) 共享订阅周期或盘口、成交，调用返回函数释放。行情报价和缩略图周期常驻。engine.snapshot(id, frame) 读取当前已计算的 K 线。
- Tick 合成基于 UTC 固定时间桶，只覆盖订阅后的数据，不填充空桶。适配器需提前处理乱序、重复、累计成交量转换及交易时段。JSONL 按输入速度读取，文件结束会标记为离线。需要交易日历的品种可由适配器提供原生 K 线。

## 验证

```bash
npm test
npm run bench
npx playwright install chromium
# 保持服务运行，另开终端执行
npm run browser
```

- 单元测试覆盖未收盘修订、淘汰、深度、共享订阅、微任务合并和模拟重连、跨来源同名品种隔离、逐笔合成和独立数据流。
- test/fanout.js 在单进程回环网络上模拟 100 个 WebSocket 客户端，每轮等所有客户端解析完毕才开始下一轮。预热 30 轮后统计 500 轮。可用 node test/fanout.js 200 1000 调整。结果包含指标更新和 JSON 编解码，不能推算公网延迟或最大并发。
- test/browser.js 通过 Chromium 验证真实数据、周期和交易对切换、盘口与成交、指标、绘图、前端断线重连和移动布局。页面内另做约 5 秒合成测试，每次 requestAnimationFrame 向消息处理器注入 20 次同一根 K 线的修订，测量帧间隔。它不测量上游网络，也不代表每条消息都独立绘制。

## 当前边界

行情由单进程缓存，Web 点数线另有磁盘快照，每组最多 600 根，实际历史长度受交易所返回限制。没有历史数据库、逐笔留存、交易下单或多实例同步。自选保存在浏览器本地。绘图仅用于当前视图，切换或重新连接会清除，图表导出仅包含图表画布。断线时界面会标识数据可能延迟。

图表使用 [TradingView Lightweight Charts™](https://www.tradingview.com/) Copyright (c) 2026 TradingView, Inc.，Apache-2.0。图标来自 Lucide 和 cryptocurrency-icons。

## 天勤期货行情

Bitget 仍是默认行情源。天勤通过独立的 Python 进程使用 [TqSdk](https://tqsdk-python.readthedocs.io/en/latest/demo/base.html)，需要快期账号、对应品种的行情权限和能连接天勤的网络。仅查询行情，不接期货资金账号。请先阅读[天勤免责声明](https://www.shinnytech.com/blog/disclaimer/)。

在 Linux 上使用 Python 3.12。首次安装可执行以下命令。

```bash
uv venv --python 3.12 .venv
uv pip install -r requirements.txt
npm ci
npm start
```

已有虚拟环境可设置 TQ_PYTHON 为解释器绝对路径。默认使用 .venv/bin/python。只看加密市场时无需安装 Python 依赖。

1. 打开 http://127.0.0.1:3000 ，点击右上角「天勤登录」，输入快期用户名和密码，填写 1 至 12 个合约。合约代码区分大小写，可填 KQ.m@SHFE.rb 等主连或有效的具体合约。支持 SHFE、INE、DCE、CZCE、GFEX、CFFEX。
2. 登录后显示当日涨跌幅（相对昨结算）、日内高低、成交额、按权限返回的买卖盘及原生 K 线。周期支持 1、5、15、30 分钟、1 小时和日线。日线采用天勤交易日，沿用系统日线键 1Dutc，非 UTC 自然日。未提供逐笔成交。
3. 点击顶部「天勤」可以切回加密市场、更换账号或合约、退出。切换行情源会保留会话，退出会终止该会话的 Python 子进程。点击「＋ 添加合约」可在当前天勤会话中追加合约，无需重新输入密码。新增后自动打开首个新增品种，其他标签页刷新后可见。替换整个列表或换账号需要重新登录。浏览器通过 HttpOnly、SameSite=Strict 的随机会话 Cookie 关联服务端内存会话。同一浏览器配置中的标签页共享登录，最长 8 小时，服务重启需重新登录。最多 8 个会话，同时最多 2 个登录请求。
4. 默认只允许回环地址的同源登录。远程访问可用 SSH 本地端口转发，或配置 HTTPS 反向代理，保留原始 Host、Origin 和 WebSocket Upgrade，并为后端设置 PUBLIC_ORIGIN=https://你的域名（不带尾部斜杠）。后端仅在可信网络内监听，代理需关闭请求体和 Cookie 日志，限制登录频率。请勿通过局域网明文 HTTP 提交账号密码。
5. 密码经 POST 请求体和子进程标准输入交给 TqAuth，应用不将其写入配置、浏览器存储、命令行或日志。SDK 认证对象在会话内保留于进程内存。TqSdk 的 wait_update 阻塞等待事件，异步监听数据变化，行情变更通过管道推送给 Node 引擎。

运行 npm run tianqin 可用 Playwright 和本地 SDK 替身验证登录失败、登录成功、跨浏览器隔离、切换行情源及退出。替身只在专用测试进程中载入，无需真实账号。真实账号的鉴权和行情权限需在实际网络下验证。

## JavaScript 自定义指标（Web / 桌面）

打开「技术指标」，切换到「自定义 JavaScript」，点击「＋ 新建」。修改代码、数值参数和输出样式，勾选启用，再点击「保存并应用」。支持主图叠加或独立副图，曲线或柱状图、颜色和线宽。每张图最多 4 个插件，每个插件最多 8 条输出。支持 JSON 导入导出，导入后默认禁用；指标随当前图表配置、指标模板和桌面工作空间保存在本机，不上传到服务端。不同浏览器或设备之间通过导出文件迁移。

代码返回包含 `calculate` 函数的对象，例如：

```js
return {
  calculate({ bar, history, state, params, ta }) {
    state.average = ta.ema(bar.close, state.average, params.period ?? 20)
    return { average: state.average }
  }
}
```

将输出样式改为只保留 `average`，展开「添加或修改参数名（JSON）」填入 `{"period":20}`。已有参数可直接在数值框调整，保存并应用后代码区下方显示最新值或运行错误。输出值必须为有限数值或 `null`（预热期间留空）。`bar` 只包含 UTC 秒时间和 OHLCV；`history` 最多 600 根，包含当前 K 线。支持普通 JavaScript 函数、嵌套、循环和递归。代码编辑区支持 Tab 缩进和 Ctrl/Command+Enter 应用，当前不包含智能补全或断点调试。

- `state` 保存跨 K 线递推状态。同根修订从上一根已收盘状态恢复，不会重复累积；收到新历史快照时从头计算。状态须可结构化克隆、可 JSON 序列化且不超过 64 KiB。不要在模块闭包变量中累积递推值。
- `ta.sma(values, n)`：简单平均，不足周期返回 `null`。
- `ta.ema(value, previous, n)`：单步 EMA，初始值使用当前值。
- `ta.ref(values, n = 1)`：读取前 n 根值，不足返回 `null`。均线周期限制 1–600。
- JavaScript 插件在客户端的沙箱 iframe 内创建独立 Worker。宿主页禁止网络连接，插件不会获得账户、交易 IPC 或 Node API。每批计算超时会终止，错误显示在图表顶部。它不提供硬性内存配额，因此仍应只运行可信来源的代码。
- 历史初始化逐根计算；实时消息按时间合并，增量提交到 Worker。脚本自行扫描 `history` 或执行复杂递归时仍需自行控制复杂度。不同图表使用独立运行实例，未实现跨图插件计算共享。
- 这是 JavaScript 插件协议，不兼容 Pine Script。首版支持数值曲线和柱状图，尚无插件绘图对象、自定义信号标记或跨品种、跨周期取数。

新增回归测试：`node --test test/plugin-runtime.test.js`；安装 Chromium 后运行 `node test/plugin-browser.js` 可在本地模拟行情下验证编辑器、绘图、超时恢复和保存，不连接交易所。可用 `CHROMIUM_PATH` 指定已有 Chromium。

## 本机 AI 接口

桌面端支持分级授权的[行情、指标、账户与复盘查询，以及图表操作和截图](docs/ai.md)。

## 点数 K 线

在网页或桌面端的周期栏选择「点数」，输入绝对价差，默认 50。支持 Bitget 逐笔成交和 Binance 聚合成交。桌面端可在不同图格使用不同点数。后端订阅示例为 `frame=P50`。

每根以开盘价为基准，向任一方向走满设定价差时收线，收盘价同时作为下一根开盘价。期间保留影线，时间和高低价差均不触发收线。跳价跨越多个档位时按边界补线，合成边界不代表真实成交。成交量只归入成交价所在的一根，恰好到边界时计入刚收完的那根。同一时刻生成多根时以微秒递增区分顺序。单次极端跳价仅保留最近 600 档。

首次从缓存和实时成交开始累计。内置指标和 JavaScript 插件均按点数 K 线计算，点数模式关闭时间倒计时。

**Web 常驻点数线**。首次打开某个市场、品种、点数组合后，服务器持续订阅成交。切换品种、周期、关闭浏览器或断网均不会停止累计。再次打开直接读取最近 600 根（含当前未完成的一根），浏览器会记住上次选择的点数模式。无人查看时不运行自定义插件，再次打开时用保留的历史重算。

- 服务器每 15 秒保存变化的快照，收到 SIGINT 或 SIGTERM 时也会保存。默认目录为仓库下的 `.pulse-points/`，可用 `POINT_DIR` 指定持久化目录。请为单个 Web 服务使用独立、可写的目录。重启后自动恢复已保存的组合、未收线状态和去重信息，无需先打开浏览器。
- 默认全站最多 32 组，可通过 `POINT_LIMIT` 调整。相同组合共享一个名额。达到上限后拒绝新增组合，已保存的组合继续运行。点「点数」可查看当前市场与品种的常驻列表、已累计根数和全站用量，直接切换或输入新点数添加。列表打开时每 6 秒更新一次。
- 删除会停止该组累计并移除服务器快照。先将所有正在查看该组的页面切换到其他周期，再点「删除 → 确认删除」。本机通过 localhost 或 127.0.0.1 可直接管理。远程部署请在启动时设置环境变量 `POINT_ADMIN_TOKEN` 为管理口令，通过 HTTPS 访问并在确认删除时输入口令。设置后本机删除也需口令。未配置口令时远程仍可查看、添加及切换。反向代理需保留 Host 和 Origin，并转发 Authorization。
- 交易所断线或服务器停机期间没有历史逐笔回补。恢复后沿用原开盘价，下一笔若跨档会按跳价规则补线，无法还原缺失期间的价格路径和成交量。异常退出可能丢失上次保存后的变化。
- 独立桌面端仍在最后一个订阅离开 30 秒后释放点数线，行情源重连后重新起算。
