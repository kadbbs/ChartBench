import { Bitget } from './bitget.js'
const spot = {
  BTC: 2,
  ETH: 2,
  SOL: 2,
  BNB: 2,
  XRP: 4,
  DOGE: 5,
  ADA: 4,
  AVAX: 3,
  LINK: 3,
  DOT: 5,
  LTC: 2,
  TRX: 5,
}
export function sources() {
  return [
    {
      venue: 'BITGET',
      market: 'SPOT',
      label: 'Bitget 现货',
      source: new Bitget(),
      products: Object.entries(spot).map(([base, precision]) => ({
        symbol: base + 'USDT',
        base,
        quote: 'USDT',
        precision,
      })),
    },
  ]
}
