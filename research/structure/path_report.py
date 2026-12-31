"""Bundle both windows into a standalone episode viewer."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

import pandas as pd

root = Path(__file__).resolve().parent
out = root / "report-path"
data = {}
for key, folder in [('recent', 'cache'), ('prior', 'cache-prior')]:
    block = data[key] = {}
    for symbol in ['BTCUSDT', 'ETHUSDT']:
        bars = pd.read_csv(root / folder / (symbol + '.csv'))
        assert bars.time.diff().dropna().eq(300).all()
        block[symbol] = [int(bars.time.iloc[0]), bars.open.tolist() + [bars.close.iloc[-1]]]
    for name, fields in [
        ('exits', 'mode count net dd ex_best'),
        ('regimes', 'start end symbol side move held between before after released none'),
        ('exit-trades', 'mode symbol side pattern opened closed entry exit tp1_time tp1 net reason'),
    ]:
        df = pd.read_csv(out / f'{key}-{name}.csv')
        df = df[df.rule.isin(['all', 'R', 'CD', 'A'])]
        block[name] = json.loads(df[['minutes', 'rule', *fields.split()]].to_json(orient='records'))
html = (root / 'path.html').read_text().replace('__DATA__', json.dumps(data, ensure_ascii=False, separators=(',', ':')))
(out / 'index.html').write_text(html)
with ZipFile(root / 'cache/Pulse-displacement.zip', 'w', ZIP_DEFLATED) as z:
    for pattern in ['*.py', '*.html', 'README.md', 'cache*/BTCUSDT*.csv', 'cache*/ETHUSDT*.csv', 'cache*/minutes.json', 'report-path/*.csv', 'report-path/index.html']:
        for path in root.glob(pattern):
            z.write(path, path.relative_to(root))
