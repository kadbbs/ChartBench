const $ = (id) => document.getElementById(id)
const dialog = document.querySelector('dialog')

export let changingSession = false
export function setupTianqin({ tq, loggedIn, assets }, modal) {
  const button = $('tq')
  button.textContent = tq ? '天勤 ▾' : loggedIn ? '切换天勤' : '天勤登录'
  if (tq) {
    for (const el of document.querySelectorAll('.stat'))
      el.firstChild.textContent = el.firstChild.textContent.replace(
        '24h',
        '当日',
      )
    $('sortChange').textContent = '当日涨跌幅'
    $('sortSymbol').textContent = '合约'
    $('book').textContent = '买卖盘'
    $('newContract').hidden = false
    $('newContract').onclick = () => {
      modal('添加天勤合约')
      $('body').innerHTML =
        `<form id="tq-form"><label>期货合约<textarea name="symbols" rows="3" required spellcheck="false" placeholder="KQ.m@SHFE.cu DCE.i2705"></textarea></label>
      <small>用空格或逗号分隔。当前已有 ${Object.keys(assets).length} 个，最多 12 个。</small>
      <div role="alert"></div><button>添加并查看</button></form>`
      const form = $('tq-form'),
        submit = form.querySelector('button'),
        alert = form.querySelector('[role=alert]')
      form.elements.symbols.focus()
      form.onsubmit = async (e) => {
        e.preventDefault()
        const symbols = form.elements.symbols.value.trim().split(/[\s,，]+/)
        submit.disabled = true
        submit.textContent = '正在订阅…'
        try {
          const response = await fetch('/tq/contracts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbols }),
          })
          if (response.ok) {
            const first = symbols.find((s) => !assets['TQ:FUTURES:' + s])
            location.replace(
              '/?market=tq&contract=' + encodeURIComponent(first),
            )
          } else alert.textContent = (await response.json()).error
        } catch {
          alert.textContent = '无法连接行情服务'
        } finally {
          submit.disabled = false
          submit.textContent = '添加并查看'
        }
      }
    }
  }
  function showLogin(expired = false) {
    modal('天勤行情登录')
    $('body').innerHTML =
      `<form id="tq-form" method="post" action="/tq/login" autocomplete="off">
   <label>快期账号<input required name="username" maxlength="128" placeholder="手机号或用户名" autocomplete="off"></label>
   <label>密码<input required name="password" type="password" maxlength="256" placeholder="快期账号密码" autocomplete="off"></label>
   <label>期货合约<textarea name="symbols" rows="3" required spellcheck="false"></textarea></label>
   <small>最多 12 个，用空格或逗号分隔。支持主连和具体合约，例如 KQ.m@SHFE.rb、SHFE.rb2705。</small>
   <p>仅用于查询行情，账号密码不写入本地存储。<a href="https://www.shinnytech.com/blog/disclaimer/" target="_blank" rel="noopener">天勤免责声明</a></p>
   <div role="alert"></div><button type="submit">登录并查看行情</button></form>`
    const form = $('tq-form'),
      submit = form.querySelector('button'),
      alert = form.querySelector('[role=alert]')
    form.elements.symbols.value = tq
      ? Object.values(assets)
          .map((a) => a.symbol)
          .join(' ')
      : 'KQ.m@SHFE.rb KQ.m@SHFE.au KQ.m@DCE.i KQ.m@CZCE.MA'
    const abort = new AbortController()
    dialog.addEventListener(
      'close',
      () => {
        abort.abort()
        form.reset()
      },
      { once: true },
    )
    if (expired) alert.textContent = '天勤会话已结束，请重新登录。'
    if (!window.isSecureContext) {
      alert.textContent = '请使用 HTTPS 或本机 http://127.0.0.1 访问后登录。'
      submit.disabled = true
    }
    form.elements.username.focus()
    form.onsubmit = async (event) => {
      event.preventDefault()
      if (submit.disabled) return
      const data = Object.fromEntries(new FormData(form))
      data.symbols = data.symbols.trim().split(/[\s,，]+/)
      alert.textContent = ''
      submit.disabled = true
      submit.textContent = '正在验证账号和行情权限…'
      form.elements.password.value = ''
      try {
        changingSession = true
        const response = await fetch('/tq/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
          signal: abort.signal,
        })
        if (response.ok) {
          location.replace('/?market=tq')
          return
        }
        changingSession = false
        alert.textContent = (await response.json()).error
      } catch {
        changingSession = false
        alert.textContent = '无法连接行情服务，请重试。'
      } finally {
        submit.disabled = false
        submit.textContent = '登录并查看行情'
      }
    }
  }
  button.onclick = () => {
    if (!loggedIn) return showLogin()
    modal('行情源')
    $('body').innerHTML =
      '<div id="tq-menu"><button id="switchFeed"></button><button id="editLogin">更换账号或合约</button><button id="logout">退出天勤登录</button></div>'
    $('switchFeed').textContent = tq ? '切换至加密市场' : '切换至天勤期货'
    $('switchFeed').onclick = () => location.replace(tq ? '/' : '/?market=tq')
    $('editLogin').onclick = () => showLogin()
    $('logout').onclick = async () => {
      try {
        changingSession = true
        const r = await fetch('/tq/logout', { method: 'POST' })
        if (r.ok) return location.replace('/')
      } catch {}
      changingSession = false
      $('logout').textContent = '退出失败，请重试'
    }
  }
  if (!loggedIn && new URLSearchParams(location.search).get('market') === 'tq')
    showLogin(true)
}
