import { Binance } from './binance.js'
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
function config(venue, perp, source, prices) {
  return {
    venue: venue.toUpperCase(),
    market: perp ? 'PERP' : 'SPOT',
    label: venue + (perp ? ' USDT 永续' : ' 现货'),
    source,
    products: Object.entries({ ...spot, ...prices }).map(
      ([base, precision]) => ({
        symbol: base + 'USDT',
        base,
        quote: 'USDT',
        precision,
      }),
    ),
  }
}
export function sources() {
  return [
    config('Bitget', false, new Bitget()),
    config('Bitget', true, new Bitget(true), { BTC: 1, SOL: 3, DOT: 3 }),
    config('Binance', false, new Binance(), { DOT: 3, BNB: 1, TRX: 4 }),
    config('Binance', true, new Binance(true), {
      BTC: 1,
      SOL: 3,
      BNB: 3,
      DOT: 3,
      TRX: 5,
    }),
  ]
}
