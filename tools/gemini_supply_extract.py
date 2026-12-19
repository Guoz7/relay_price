"""Offline, read-only extraction for the Gemini procurement review."""
import argparse, csv, gzip, hashlib, json, re, zlib, os
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
D = ROOT / 'relay-compare/data'
B = ROOT / 'procurement-runs/wholesale-gemini-20261212'
S = B / 'sourcing-20261212'
T = ROOT / 'procurement-runs/t2-evidence-review-20261213'
R = B / 'runs/proc-20261211T175000Z-681db003'
OUT = B / 'supply-review-20261213'
MODELS = ('gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash')
LIMIT = re.compile('\\d\\s*[kmb亿万w]?\\+?\\s*(?:tpm|rpm)|(?:tpm|rpm)\\s*[:：≤=]?\\s*[\\d]|[千万亿]级并发|并发\\s*(?:上限|高达|可达|限制|支持|[:：≤=约为])?\\s*\\d+(?![\\d.小时%折系])|\\d+\\s*[万w千k]?\\+?\\s*(?:个|路)?并发|亿\\s*token|\\d+\\s*[千万亿]\\s*(?:吞吐|请求)', re.I)
BIZ = re.compile('批发|下游|代理专用|代理专属|支持转售|可外接|大客户|专属分组|独享|独立渠道|企业定制|高并发定制|专线供应|量大优惠|禁止转售|严禁转售|不可商用|禁止商业|禁止外接|禁止中转|禁止套娃')
WARN = re.compile('反代|反重力|逆向|混[合池]|[波抖]动|紧张|不稳定|无货|断供|下架|停止供应|排队|缺货|降级|限量|暂[无停]|福利|公益|弃用|封号|蒸馏|低并发|antigravity|\\bAnti\\b|\\bkiro\\b|cursor', re.I)
COUNT_KEYS = re.compile('(_tpm|^tpm|^rpm|_rpm|statistic|count|^total|traffic|active_|request_|users|tokens|throughput|concurr)', re.I)

def rows(p):
    with p.open(encoding='utf-8-sig', newline='') as f:
        yield from csv.DictReader(f)

def sha(b):
    return hashlib.sha256(b).hexdigest()

def public_text(x):
    s = re.sub('https?://\\S+|\\S+@\\S+|\\b(?:sk|rk|eyJ)[-_][\\w-]+|[A-Za-z0-9_/-]{31,}|(?<!\\d)\\d{7,}(?!\\d|\\s*(?:[tTrR][pP][mM]|token))', '[…]', str(x))
    return ' '.join(re.sub('<[^>]*>', ' ', s).split())[:230]

def scope():
    return {p.name[:-8] for p in (D / 'raw').glob('*.json.gz')} | {r['domain'] for r in rows(T / 'tracked_prices.csv') if r['model'] in MODELS} | {r['域名'] for r in rows(S / '供应商证据.csv')}

def scan(domain):
    if not re.fullmatch('[\\w.-]+', domain):
        return {'d': domain, 'error': 'invalid domain'}
    p = D / 'raw' / (domain + '.json.gz')
    try:
        data = p.read_bytes()
        doc = json.loads(gzip.decompress(data))
    except (ValueError, EOFError, OSError, zlib.error) as ex:
        return {'d': domain, 'error': type(ex).__name__}
    if not isinstance(doc, dict):
        return {'d': domain, 'error': 'invalid document'}
    st = doc.get('status') or {}
    pr = doc.get('pricing') or {}
    if not isinstance(st, dict) or not isinstance(pr, dict):
        return {'d': domain, 'error': 'structure'}
    usable = pr.get('usable_group') or {}
    ratio = pr.get('group_ratio') or {}
    usable = usable if isinstance(usable, dict) else {}
    ratio = ratio if isinstance(ratio, dict) else {}
    targets = []
    groups = set()
    for item in pr.get('data') or []:
        if not isinstance(item, dict) or item.get('model_name') not in MODELS:
            continue
        gs = item.get('enable_groups') or []
        gs = [x for x in gs if isinstance(x, str)] if isinstance(gs, list) else []
        groups.update(gs)
        targets.append({'m': item['model_name'], 'groups': gs, **{k: item[k] for k in ('quota_type', 'model_ratio', 'model_price', 'completion_ratio', 'cache_ratio', 'create_cache_ratio', 'cache_creation_ratio', 'billing_mode', 'billing_expr', 'supported_endpoint_types') if k in item}})
        if isinstance(item.get('group_price'), dict):
            targets[-1]['group_price'] = {g: {k: v for k, v in rec.items() if k in ('type', 'price', 'group_ratio', 'completion_ratio', 'cache_hits_ratio', 'cache_creation_ratio', 'create_cache_ratio') and type(v) in (int, float)} for g, rec in item['group_price'].items() if g in gs and isinstance(rec, dict)}
    signals = {}
    off = 0
    for group in sorted(groups | set(usable)):
        note = str(usable.get(group) or '')
        txt = group + ' ' + note
        flags = [tag for tag, pat in [('量化', LIMIT), ('商务', BIZ), ('提醒', WARN)] if pat.search(txt)]
        if group not in groups:
            if '量化' in flags:
                off += 1
            continue
        signals[group] = {'ratio': ratio.get(group), 'flags': flags, 'blurb': public_text(note)}
    news = []
    for ann in st.get('announcements') or []:
        if not isinstance(ann, dict):
            continue
        title = public_text(ann.get('title') or '')
        excerpt = public_text(ann.get('excerpt') or '')
        combined = title + ' ' + excerpt
        if re.search('gemini|谷歌|carbon|argon|下游|批发|tpm|rpm', combined, re.I) or LIMIT.search(combined) or BIZ.search(combined):
            news.append([public_text(ann.get('date') or '')[:24], title, excerpt])
    return {'d': domain, 'sha': sha(data), 'at': doc.get('fetched_at'), 'register': st.get('register_enabled'), 'system': public_text(doc.get('system') or ''), 'name': public_text(st.get('system_name') or ''), 'news': news, 'price': st.get('price'), 'exchange': st.get('usd_exchange_rate'), 'version': public_text(st.get('version') or ''), 'models': len(pr.get('data') or []), 'extra': off, 'counts': [k for k, v in st.items() if COUNT_KEYS.search(k) and type(v) in (int, float)], 'targets': targets, 'groups': signals}

def history(path):
    blob = path.read_bytes()
    doc = json.loads(gzip.decompress(blob))
    data = []
    for k, v in doc['q'].items():
        if '|gemini-' not in k:
            continue
        parts = k.split('|')
        if len(parts) != 3 or parts[1] not in MODELS or parts[2] != 'standard':
            continue
        if len(v) < 8 or v[0] != 'token' or (not v[1]) or (not v[2]) or (min(v[1:3]) <= 0) or (v[1] == v[2]):
            continue
        data.append([parts[0], parts[1], v[-1], v[1], v[2]])
    data.sort(key=lambda x: tuple(map(str, x)))
    return {'file': path.name, 'sha': sha(blob), 'at': doc['run_at'], 'n': len(data), 'prices_hash': sha(json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()), 'quotes': data}

def export(pool, source, fn, name, chunk):
    dst = OUT / name
    tmp = dst.with_suffix(f'.{os.getpid()}.part')
    ct = Counter()
    seen = set()
    with tmp.open('w', encoding='utf-8', newline='\n') as f:
        for r in pool.map(fn, source, chunksize=chunk):
            if 'prices_hash' in r:
                sig = r['prices_hash']
                if sig in seen:
                    del r['quotes']
                seen.add(sig)
            ct[r.get('error', 'ok')] += 1
            f.write(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n')
    with tmp.open(encoding='utf8') as check:
        keys = [json.loads(line)['d' if fn == scan else 'file'] for line in check]
    expected = list(source) if fn == scan else [p.name for p in source]
    if not keys or keys != expected or len(set(keys)) != len(keys):
        raise ValueError('incomplete export')
    if fn == scan and ct['ok'] != len(list((D / 'raw').glob('*.json.gz'))):
        raise ValueError(dict(ct))
    tmp.replace(dst)
    print(name, dict(ct), 'unique price tables', len(seen), flush=True)

def main():
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument('--only', choices=['history', 'raw', 'both'], default='both')
    a.add_argument('--workers', type=int, default=4)
    o = a.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(max_workers=o.workers) as pool:
        if o.only != 'raw':
            export(pool, sorted((D / 'history').glob('2026*.json.gz')), history, 'history.jsonl', 1)
        if o.only != 'history':
            export(pool, sorted(scope()), scan, 'catalog.jsonl', 8)
if __name__ == '__main__':
    main()
