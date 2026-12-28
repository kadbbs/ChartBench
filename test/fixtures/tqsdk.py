"""Local SDK double loaded only by test/tianqin.js via PYTHONPATH."""
import asyncio
from types import SimpleNamespace
import pandas as pd


class TqAuth:
    def __init__(self, username, password):
        if username != 'fixture' or password != 'demo-only':
            raise Exception('用户权限认证失败')


class Chan:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass

    def __aiter__(self):
        return self

    async def __anext__(self):
        await asyncio.Future()


class Quotes(list):
    def __await__(self):
        return asyncio.sleep(0, result=self).__await__()


class TqApi:
    def __init__(self, **kwargs):
        self.loop = asyncio.new_event_loop()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.loop.close()

    def create_task(self, coroutine):
        return self.loop.create_task(coroutine)

    def wait_update(self):
        self.loop.run_forever()

    def register_update_notify(self, obj):
        return Chan()

    def get_quote_list(self, symbols):
        return Quotes([SimpleNamespace(price_decs=0, datetime='2026-12-28 09:12:00',
                                last_price=3000, pre_settlement=2900, highest=3010,
                                lowest=2800, amount=90000, ask_price1=3001, ask_volume1=2,
                                bid_price1=3000, bid_volume1=1) for symbol in symbols])

    async def get_kline_serial(self, symbol, seconds, data_length):
        return pd.DataFrame([dict(datetime=(1700000000+i*seconds)*10**9, open=2900+i,
                                  high=2910+i, low=2890+i, close=2902+i,
                                  volume=i) for i in range(100)])
