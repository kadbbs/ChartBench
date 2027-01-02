import { z } from 'zod'
import { studies, settingsFor } from '../market/studies.js'
import { seconds } from '../market/frames.js'
import { Failure } from './access.js'

const window = z
  .int()
  .min(0)
  .optional()
  .describe('窗口编号，0 为主窗口。通过 chart.list 查看已打开的副屏')
const target = {
  window,
  pane: z
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe('从 1 开始的图格编号，省略时使用当前图格'),
}
const frame = z.enum(Object.keys(seconds))
const id = z
  .string()
  .min(1)
  .max(80)
  .describe('完整品种 ID，如 BITGET:PERP:BTCUSDT')
const time = z.int().positive().max(9999999999).describe('Unix 秒，不是毫秒')
const price = z.number().positive().max(1e12)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const drawing = {
  ...target,
  id,
  frame,
  label: z.string().trim().max(48).optional(),
  color: color.optional(),
}
const point = z.strictObject({ time, price })
export const layouts = { one: 1, pair: 2, stack: 2, three: 3, quad: 4 }

export function registerCharts(access, hub, dispatch) {
  function tool(action, description, shape, check = () => true) {
    const readOnly = ['list', 'state', 'screenshot'].includes(action)
    const scope = action === 'screenshot' ? 'capture' : 'chart'
    access.register(
      'chart.' + action,
      scope,
      description,
      shape,
      async (args, { active }) => {
        for (const row of args.panes ?? [args]) {
          if (row.id && !hub.instruments.has(row.id))
            throw new Failure('INVALID_INSTRUMENT')
          if (
            row.id &&
            row.frame &&
            !hub.instruments.get(row.id).frames.includes(row.frame)
          )
            throw new Failure('INVALID_ARGUMENTS')
        }
        if (!check(args)) throw new Failure('INVALID_ARGUMENTS')
        return dispatch(action, args, active)
      },
      readOnly,
    )
  }
  tool('list', '列出桌面已打开的主窗口和副屏编号', {})
  tool('state', '查看指定窗口的布局、图格品种、周期、指标、AI 图层及就绪状态', {
    window,
  })
  tool('new_window', '新建一个只读观察窗口，返回副屏编号。最多 8 个副屏', {})
  tool(
    'set_layout',
    '更改窗口布局。pair 左右，stack 上下，three 一主两副，quad 四图。panes 如提供须按图格顺序填满，独立设置品种和周期，不传播联动',
    {
      window,
      layout: z.enum(Object.keys(layouts)),
      panes: z.array(z.strictObject({ id, frame })).min(1).max(4).optional(),
    },
    (a) => !a.panes || a.panes.length === layouts[a.layout],
  )
  tool(
    'open',
    '更改指定图格品种，可同时设置周期。主窗口当前图格会同步下单面板品种',
    { ...target, id, frame: frame.optional() },
  )
  tool('set_timeframe', '只更改指定图格周期', { ...target, frame })
  tool(
    'set_indicator',
    '显示、隐藏或修改指定指标，保留其余设置。参数顺序见 indicator.list',
    {
      ...target,
      key: z.enum(Object.keys(studies)),
      enabled: z.boolean(),
      params: z.array(z.number()).max(6).optional(),
      colors: z.array(color).max(4).optional(),
      width: z.int().min(1).max(4).optional(),
    },
    (a) => {
      const checked = settingsFor(a.key, a)
      return ['params', 'colors'].every(
        (k) =>
          !a[k] ||
          (a[k].length === checked[k].length &&
            a[k].every((v, i) => checked[k][i] === v)),
      )
    },
  )
  tool(
    'draw_line',
    'AI 图层添加水平线（price）或趋势线段（from 和 to），须匹配图格品种及周期',
    {
      ...drawing,
      price: price.optional(),
      from: point.optional(),
      to: point.optional(),
    },
    (a) =>
      a.price !== undefined
        ? !a.from && !a.to
        : !!a.from && !!a.to && a.from.time < a.to.time,
  )
  tool(
    'draw_zone',
    '添加水平价格区域，可指定起止 Unix 秒',
    {
      ...drawing,
      low: price,
      high: price,
      start: time.optional(),
      end: time.optional(),
    },
    (a) => a.low < a.high && ((!a.start && !a.end) || a.start < a.end),
  )
  tool('add_marker', '按 Unix 秒和价格添加 AI 标记', {
    ...drawing,
    time,
    price,
  })
  tool('set_layer', '显示或隐藏指定图格的 AI 图层', {
    ...target,
    visible: z.boolean(),
  })
  tool(
    'clear_drawings',
    '仅删除指定图格当前品种和周期的 AI 绘图，可按 drawingId 删除单条',
    { ...target, id, frame, drawingId: z.uuid().optional() },
  )
  tool(
    'screenshot',
    '获取可见图格行情画布和 AI 图层的 PNG，可能包含持仓线和历史成交，不包含侧栏或弹窗',
    target,
  )
}
