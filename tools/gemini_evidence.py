"""Rebuild the local December procurement view from archived observations only."""
from pathlib import Path
import gzip
import json
from math import ceil
from statistics import median

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data'
DOMAINS = '''api.xcode.best kuaipao.pro botcf.com ai.juguang.chat meinianda.top us.deepkey.top
poloai.top toapis.com ai.t8star.org aiwo.biezou.com api.dzzi.ai api.aigcbest.top api.ccode.vip packyapi.ai'''.split()
models = ['gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash']
with gzip.open(DATA / 'timeseries.json.gz') as stream:
    series = json.load(stream)['s']
status = json.loads((DATA / 'status-pages.json').read_text('utf8'))['stations']
with gzip.open(DATA / 'history/20261208T014305.json.gz') as stream:
    quotes = json.load(stream)['q']
latest = {}
for line in (DATA / 'verifications/events.jsonl').read_text('utf8').splitlines():
    event = json.loads(line)
    if event['model'] not in models or event['source_name'] != 'hvoyai' or not event['metrics'].get('samples'):
        continue
    key = event['domain'], event['model']
    if key not in latest or latest[key]['verified_at'] < event['verified_at']:
        latest[key] = event


def health(domain):
    pts = sorted(p for p in series[domain] if p[1] in (0, 1) and p[0] < '2026-12-10')
    assert len(pts) == len({p[0] for p in pts})
    ms = sorted(p[2] for p in pts if p[1] and p[2] and p[2] > 0)
    fail = [p[0] for p in pts if not p[1]]
    s = status.get(domain, {})
    return dict(domain=domain, start=pts[0][0], end=pts[-1][0], days=len({p[0][:10] for p in pts}),
                n=len(pts), ok=len(pts)-len(fail), failures=fail, timed=len(ms),
                p50=median(ms) if ms else None, p95=ms[ceil(.95*len(ms))-1] if ms else None,
                uptime=s.get('uptime24h'), checked=s.get('checkedAt'), up=s.get('upCount'), total=s.get('monitorCount'))


def bench(key):
    domain, model = key
    e = latest[key]
    m = e['metrics']
    for category in ('standard', 'promo'):
        q = quotes.get(f'{domain}|{model}|{category}')
        if q and q[0] == 'token' and None not in q[1:3]:
            price = f'{q[1]} / {q[2]} · {q[-1]}' + ('（促销）' if category == 'promo' else '')
            break
    else:
        price = '—'
    return dict(domain=domain, model=model, date=e['verified_at'][:10], samples=m['samples'],
                rate=round(100*m['pass_rate'], 2), ms=m['latency_ms'], url=e['proof_url'], price=price)


rows = [health(d) for d in DOMAINS]
external = sorted(map(bench, latest), key=lambda r: (models.index(r['model']), -r['rate'], r['ms']))
for r in rows:
    print(r['domain'], r['start'], r['days'], r['ok'], r['n'], r['p50'], r['p95'], r['failures'][:2])
print(len(external), sum(r['n'] for r in rows), sum(r['ok'] for r in rows))
out = ROOT / 'v2/apps/web/src/pages/gemini-evidence.json'
out.write_text(json.dumps(dict(sites=rows, tests=external), ensure_ascii=False, indent=2)+'\n', encoding='utf8')
