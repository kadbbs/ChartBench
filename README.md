# Pulse 行情终端

Node.js 22+，需要能访问 Bitget 的公开 REST 和 WebSocket。无需 API Key。

```bash
npm ci
npm start
```

打开 http://127.0.0.1:3000 。默认仅监听回环地址，可通过 HOST 和 PORT 修改。前端文件随启动构建，静态资源在进程启动时读入并预压缩，改动后重新启动。生产环境可在构建后直接运行 node server.js。公网部署时需自行配置 HTTPS、WebSocket 反向代理、连接限额和访问控制。

## 数据路径

1. market/bitget.js 管理一条公共 WebSocket、订阅变更、心跳和断线退避。启动时读取一次 ticker 快照，为 12 个 USDT 现货交易对预热小时线，供列表最近 48 根小时线的缩略图使用。其他周期首次打开才加载。日线按 UTC 0 点分界，界面显示 UTC+8。
2. market/hub.js 按交易对和周期共享历史及实时流。历史请求进行时缓存实时 K 线，收到快照后按时间合并。重连时重新订阅并补历史，失败按指数退避重试。非小时线最后一个浏览器离开 30 秒后释放。盘口和成交按当前标签订阅。
3. market/indicators.js 在后端计算 MA7/25/99、MACD(12,26,9)、单根涨幅、缩略图坐标和盘口累计深度。MACD 柱值为 2 × (DIF − DEA)，EMA 以首个收盘价初始化。同一根 K 线的修订以前一根已收盘状态为基准。24h 统计使用交易所字段。
4. 行情到达即触发处理，微任务合并同批变化，每个订阅组共享序列化结果。发送缓冲超过 512 KiB 的慢连接会被断开，由浏览器重连取新快照。无行情定时查询或固定推送周期。心跳、订阅变更限速、缓存回收、失败重试和页面时钟独立运行。
5. server.js 提供 GET /config 和 WebSocket /stream?symbol=BTCUSDT&frame=1H。服务端以 JSON 发送 quotes、online、bars、patch、book 或 trades。浏览器发送纯文本 book 或 trades 切换明细。web/ 只连同源服务，收到数据后按需安排下一帧，合并同一时间戳的变化，首屏 setData，后续 update。

## 扩展行情源

在 market/ 中实现与 Bitget 相同的适配器，并在 server.js 替换 source。标准周期键沿用现有 intervals。新增 USDT 交易对在 assets 配置小数精度，可选在 web/main.js 添加图标。

- name 和 intervals 分别为源名称和支持的周期数组。
- history(symbol, frame) 异步返回时间升序的 {time, open, high, low, close, volume} 数组。time 是 Unix 秒，成交量用基础币。
- tickers(symbols) 异步返回 {symbol, price, high, low, change, volume, ts} 数组。change 是百分数，volume 是 24h 计价币成交额，ts 是毫秒。
- connect(emit) 返回 (symbol, kind, enabled) 订阅控制函数。收到数据时调用 emit(kind, symbol, payload)。kind 为周期键、ticker、book 或 trade。盘口传入含 asks 和 bids 的五档快照，各档为 [price, size]，最优价在前。成交传入 {ts, price, size, buy, id} 数组。通过 emit('online', null, boolean) 通知连接状态，重连成功时 emit('resync')。

## 验证

```bash
npm test
npm run bench
npx playwright install chromium
# 保持服务运行，另开终端执行
npm run browser
```

- 单元测试覆盖未收盘修订、淘汰、深度、共享订阅、微任务合并和模拟重连。
- test/fanout.js 在单进程回环网络上模拟 100 个 WebSocket 客户端，每轮等所有客户端解析完毕才开始下一轮。预热 30 轮后统计 500 轮。可用 node test/fanout.js 200 1000 调整。结果包含指标更新和 JSON 编解码，不能推算公网延迟或最大并发。
- test/browser.js 通过 Chromium 验证真实数据、周期和交易对切换、盘口与成交、指标、绘图、前端断线重连和移动布局。页面内另做约 5 秒合成测试，每次 requestAnimationFrame 向消息处理器注入 20 次同一根 K 线的修订，测量帧间隔。它不测量上游网络，也不代表每条消息都独立绘制。

## 当前边界

单进程内存缓存，每组最多 600 根，实际历史长度受交易所返回限制。没有历史数据库、逐笔留存、交易下单或多实例同步。自选保存在浏览器本地。绘图仅用于当前视图，切换或重新连接会清除，图表导出仅包含图表画布。断线时界面会标识数据可能延迟。

图表使用 [TradingView Lightweight Charts™](https://www.tradingview.com/) Copyright (c) 2026 TradingView, Inc.，Apache-2.0。图标来自 Lucide 和 cryptocurrency-icons。
