"""Reconcile the archived public census and Gemini catalog without network calls."""
import json
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from gemini_supply_review import OUT, T, MODELS, coverage, rows, save, data, exclusion

P = T.parent / 't2-all-sites-20261212' / 'massive-telemetry'


def groups(index):
    path = (P / index['pack_file']).resolve()
    assert path.is_relative_to((P / 'evidence-packs-public').resolve())
    try:
        doc = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return '缺公开包', []
    # The public index stores the first 16 hexadecimal digits of the 64-digit root.
    if (doc['domain'] != index['domain'] or doc['finished_at'] != index['ts']
            or not re.fullmatch('[0-9a-f]{64}', doc['pack_root_hash'])
            or doc['pack_root_hash'][:16] != index['pack_root_hash']
            or doc['models_count'] != index['models_count']):
        return '域名或摘要不一致，未使用', []
    names = [g for g in doc.get('groups') or [] if isinstance(g, str)]
    return '有分组' if names else '无分组名', names


def main():
    ct = Counter(r['domain'] for r in rows(P/'master-44731-stations-enriched.csv'))
    census = {r['domain'] for r in rows(P/'unified-4audience-all-44731.csv')}
    cat = {r['d']:r for r in map(json.loads,(OUT/'catalog.jsonl').open(encoding='utf8'))}
    idx = {r['domain']:r for r in map(json.loads,(P/'public-packs-index.jsonl').open(encoding='utf8'))}
    sources = set(data('mine-sources'))
    universe = set(ct) | census | cat.keys() | idx.keys() | sources | data('intel').keys() | data('stations-state').keys()
    extra = sorted(d for d in universe - cat.keys() if idx.get(d,{}).get('models_count'))
    with ThreadPoolExecutor(max_workers=8) as pool:
        expanded = dict(zip(extra, pool.map(groups, (idx[d] for d in extra))))
    print('master',sum(ct.values()),len(ct),'unified',len(census),'union',len(universe),'expanded',len(extra))
    result = []
    for d in sorted(universe):
        x = cat.get(d,{})
        sets = coverage(x)
        state, gs = expanded.get(d, ('', []))
        hints = sorted(g for g in gs if re.search('gemini|谷歌|vertex|aistudio|google.ai|carbon|argon',g,re.I))
        biz = sorted(g for g in gs if re.search('大客户|批发|下游|企业|专线|独享|高并发|代理专属',g))
        if sets[0]: classification = 'Carbon有组'
        elif any(t['m']==MODELS[0] for t in x.get('targets',[])): classification = 'Carbon未标组'
        elif 'sha' in x: classification = '快照无精确Carbon'
        elif hints: classification = '仅有Gemini相关组名'
        elif state: classification = '有模型数待核型号'
        else: classification = '缺型号证据'
        r=idx.get(d,{})
        result.append(dict(域名=d,排除依据=exclusion(d),总表行数=ct[d],汇总表=d in census,发现库=d in sources,旧目录=d in cat,型号证据=classification,三款同组数=len(set.intersection(*sets)) if 'sha' in x else '',补充包=state,关联分组=' | '.join(hints),商务组名=' | '.join(biz),公开包模型数=r.get('models_count'),时间=x.get('at') or r.get('ts'),目录SHA或公开包摘要=x.get('sha') or r.get('pack_root_hash')))
    print(Counter(r['型号证据'] for r in result),Counter(r['补充包'] for r in result))
    print('new business hints',[(r['域名'],r['关联分组'][:54],r['商务组名'][:45]) for r in result if r['关联分组'] and r['商务组名']][:28])
    save('全库型号覆盖',result)


if __name__=='__main__':
    main()
