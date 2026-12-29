# Pulse 桌面交易端

Windows、macOS 和 Linux 共用一套 Electron 客户端。行情引擎和 Bitget 签名请求在本机主进程运行，不需要部署网页服务器。桌面客户端仅展示 Bitget 的 12 个 USDT 品种，支持统一账户 UTA v3 的现货与 USDT 永续。网页保留原有多源行情，不提供交易接口。

![桌面终端](../docs/pulse-desktop.png)

## 开始使用

解压整个发布目录。Windows 打开 Pulse.exe，macOS 打开 Pulse.app，Linux 运行目录下的 Pulse。当前压缩包是开发测试版本，未经发布签名或公证。系统阻止运行时可在对应平台从源码构建，并按组织的安全策略签名和分发。

1. 点击右上角「连接 API」，选择模拟盘或实盘。首次连接默认模拟盘。请使用对应环境的 HMAC API Key、Secret Key 和 Passphrase。密钥需具备统一账户读取委托和交易权限，不需要提现权限。不要把密钥放入代码、截图或聊天消息。
2. 连接通过查询当前品种未成交委托验证读取权限。交易权限仍由交易所逐笔检查。模拟盘需要独立的模拟密钥，每次请求附带 paptrading 头。图表和盘口使用公开市场行情，模拟盘撮合结果可能不同。
3. 选择市场和交易对。限价委托可点盘口填入价格，默认 GTC。现货市价买入输入 USDT 金额，现货卖出、现货限价买入和永续委托输入基础币数量。切换买卖方向或下单类型后需要重新填写数量。
4. 永续需选择与账户一致的持仓模式。双向持仓的买入和卖出默认开多和开空，选中平仓后分别平空和平多。单向持仓勾选只减仓会发送 reduceOnly，未勾选时可能反向开仓。客户端不会修改账户持仓模式、杠杆或保证金配置。
5. 点击预览。主进程按交易所品种规则检查数量、价格精度、步长和可确定的最低委托金额。市价单的最终成交价和部分限制由交易所决定。对照系统确认框中的环境、方向、数量和价格，选择确认后才提交。取消对话框不会发单。
6. 当前委托显示所选品种接口返回的首批未成交订单，可能包含从其他设备提交的委托。切换品种、下单和撤单会刷新，也可以手动刷新。撤销单笔委托前会重新查询并确认。查单框支持本客户端生成的 32 位客户订单号。返回受理回执不表示已经成交。超时或结果未知时先复制客户订单号，点击查单并在交易所核实，不要立即重下。客户端不会自动重发交易请求。
7. 断开 API 或关闭客户端后需重新输入密钥。已提交的委托继续在交易所有效。客户端不持久化 API 凭据或订单回执。实盘使用前建议用模拟账户验证完整流程。

## 从源码构建

在仓库根目录使用 Node.js 22.12+ 和 npm。桌面客户端不依赖 Python。首次启动或打包需要下载 Electron 运行时。

```bash
npm ci
npm run desktop
```

运行以下命令可在本机平台生成应用目录。输出位于 release/，可按需压缩。分发前请在对应系统核验应用并按平台要求签名。建议 macOS 包在 Mac 上构建以启用 Electron 的 ASAR 完整性检查。

```bash
npm run desktop:pack
# 或指定目标平台和架构
npm run desktop:pack -- win32 x64
npm run desktop:pack -- darwin arm64
npm run desktop:pack -- darwin x64
npm run desktop:pack -- linux x64
```

`npm test` 使用本地模拟接口验证签名、数量规则、仓位方向、确认流程、超时处理和撤单。`npm run desktop:test` 需要图形环境和 Bitget 公开行情网络。测试在独立 Electron 进程中替换私有请求和确认框，不使用真实凭据。

## 接口与边界

- [Bitget UTA 签名](https://www.bitget.com/docs/uta/rest-api) 和 [模拟交易](https://www.bitget.com/docs/uta/demo-trading/rest-api)
- [下单](https://www.bitget.com/legacy-docs/uta/trade/Place-Order)、[未成交委托](https://www.bitget.com/legacy-docs/uta/trade/Get-Order-Pending)、[查单](https://www.bitget.com/legacy-docs/uta/trade/Get-Order-Details)、[撤单](https://www.bitget.com/legacy-docs/uta/trade/Cancel-Order)
- 图表使用 [TradingView Lightweight Charts™](https://www.tradingview.com/) Copyright (c) 2026 TradingView, Inc.，Apache-2.0。
