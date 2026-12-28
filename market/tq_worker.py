"""Private TqSdk session. stdin is the control channel, stdout only carries JSON."""
import asyncio
import json
import contextlib
import math
import sys
from datetime import datetime, timedelta, timezone

CST = timezone(timedelta(hours=8))


def send(**packet):
    print(json.dumps(packet, allow_nan=False, separators=(',', ':')), flush=True, file=sys.__stdout__)


def number(value):
    return float(value) if math.isfinite(value) else None


def quote_packet(q):
    price = number(q.last_price)
    previous = number(q.pre_settlement)
    if price is None or not q.datetime:
        return None
    ts = datetime.fromisoformat(q.datetime).replace(tzinfo=CST).timestamp()
    return dict(ts=int(ts * 1000), price=price, high=number(q.highest),
                low=number(q.lowest), volume=number(q.amount),
                change=(price / previous - 1) * 100 if previous else None)


def book_packet(q):
    def levels(side):
        result = []
        for i in range(1, 6):
            price = number(getattr(q, f'{side}_price{i}', math.nan))
            size = getattr(q, f'{side}_volume{i}', 0)
            if price is not None and size > 0:
                result.append([price, int(size)])
        return result
    return dict(asks=levels('ask'), bids=levels('bid'))


def bar(row):
    if not row.datetime or not all(math.isfinite(x) for x in
                                    (row.datetime, row.open, row.high, row.low, row.close, row.volume)):
        return None
    return dict(time=int(row.datetime) // 1_000_000_000, open=float(row.open),
                high=float(row.high), low=float(row.low), close=float(row.close),
                volume=float(row.volume))


async def watch_bars(api, symbol, frame, seconds):
    key = dict(symbol=symbol, frame=frame)
    df = await asyncio.shield(api.get_kline_serial(symbol, seconds, data_length=600))
    bars = [b for row in df.itertuples() if (b := bar(row))]
    send(**key, bars=bars)
    last = bars[-1]['time'] if bars else 0
    async with api.register_update_notify(df) as updates:
        async for _ in updates:
            newest = bar(df.iloc[-1])
            if not newest:
                continue
            if newest['time'] != last:
                # Include any final revision and skipped bars after reconnection.
                patch = [b for row in df.itertuples() if (b := bar(row)) and b['time'] >= last]
                last = newest['time']
            else:
                patch = [newest]
            send(**key, patch=patch)


async def commands(api, quotes):
    reader = asyncio.StreamReader()
    loop = asyncio.get_running_loop()
    transport, protocol = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    tasks = {}
    while raw := await reader.readline():
        cmd = json.loads(raw)
        if cmd['op'] == 'add':
            symbols = cmd['symbols']
            try:
                new_quotes = await asyncio.wait_for(api.get_quote_list(symbols), 25)
                products = [dict(symbol=s, base=s.split('.')[-1], quote='CNY',
                                 precision=int(q.price_decs))
                            for s, q in zip(symbols, new_quotes, strict=True)]
                quotes.update(zip(symbols, new_quotes))
                send(added=products)
            except Exception:
                send(added=[])
            continue
        if cmd['op'] == 'watch':
            symbol = cmd['symbol']
            tasks[symbol] = api.create_task(watch_quote(api, symbol, quotes[symbol]))
            continue
        symbol, frame = cmd['symbol'], cmd['frame']
        if symbol not in quotes:
            continue
        key = (symbol, frame)
        if cmd['op'] == 'stop':
            task = tasks.pop(key, None)
            if task:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
        elif key not in tasks:
            tasks[key] = api.create_task(watch_bars(api, symbol, frame, cmd['seconds']))
    raise SystemExit


async def watch_quote(api, symbol, q):
    def publish():
        send(symbol=symbol, tick=quote_packet(q), book=book_packet(q))
    publish()
    async with api.register_update_notify(q) as updates:
        async for _ in updates:
            publish()


def main():
    sys.stdout = sys.stderr
    from tqsdk import TqApi, TqAuth
    login = json.loads(sys.stdin.buffer.readline())
    symbols = login.pop('symbols')
    auth = TqAuth(login.pop('username'), login.pop('password'))
    with TqApi(auth=auth, debug=False, disable_print=True) as api:
        quotes = dict(zip(symbols, api.get_quote_list(symbols), strict=True))
        products = [dict(symbol=s, base=s.split('.')[-1], quote='CNY',
                         precision=int(q.price_decs)) for s, q in quotes.items()]
        send(products=products)
        # Retain every root task even when an SDK wrapper only keeps weak references.
        tasks = [api.create_task(watch_quote(api, s, q)) for s, q in quotes.items()]
        tasks.append(api.create_task(commands(api, quotes)))
        while True:
            api.wait_update()


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Do not forward SDK messages, tokens, account names or tracebacks.
        message = str(exc)
        if '用户权限认证失败' in message:
            send(error='auth')
        elif '合约' in message or '不支持查看' in message or '代码' in message:
            send(error='contract')
        else:
            send(error='service')
