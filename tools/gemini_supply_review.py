"""Rebuild historical RFQ tables from local public snapshots only."""
import csv
import gzip
import json
import re
from collections import Counter, defaultdict
from decimal import Decimal
from statistics import median

from gemini_exclusions import exclusion
from gemini_supply_extract import D, T, OUT, MODELS, rows, scope, scan, sha, LIMIT, BIZ, public_text

# Also check qualitative claims in the saved descriptions, without altering raw flags.
CAPACITY = re.compile(LIMIT.pattern + r'|(?:上万|数万|几千|数千)\s*(?:并发|rpm)|(?:没有|不限|无限|不限制|无)\s*rpm|rpm\s*(?:不限|无限)|\btpm\b|每分钟', re.I)

# Reasons are analyst judgments. A group flag never establishes the supplier's capacity.
NOTES = {
    'pro.gemai.cc': '暂停｜价格页超时，首页写测试与体验，商用及当前价待核',
    '7777777api.com': '暂缓｜Gemini-Pro 宣称上万并发，未载明单客保底和持续时间',
    'e-flowcode.cc': '暂缓｜不限 RPM 的表述未说明可交付的单客 TPM',
    'relayq.top': '降级｜本次公开方案只搜到 Gemini Ultra，未见旧批发组',
    'seeinglab.top': '降级｜公开列表未见 Argon，不能沿用旧 VT 组 2 万并发',
    'zl.yyapi.cloud': '淘汰本轮｜Vertex 筛选后三款卡片状态56.78%、41.12%、74.55%，非独立组证明',
    'direct.tokenmarket.cheap': '暂缓｜Vertex 三款30天已知分钟为0、0、5，Flash卡片67.67%',
    'cf.doro-chat.com': '淘汰本轮｜首页两次超时，旧快照域龄不足',
    'api.xctokens.com': '观察｜公告提量大对接，未指明 Gemini 批发条件',
    'api.apiyi.com': '历史对照｜缺单客容量，默认组 Carbon 14/70 超限',
    'api.laozhang.ai': '观察｜目录同组，缺同域已分级兑率与容量',
    'api.linkapi.ai': '暂缓｜11月13日公告提示可能路由到 Flash Lite，需锁定原型号',
    'linkapi.ai': '旧站对照｜不借用主域较早价格或样本给 API 子域',
    'apinebula.ai': '暂缓｜关联 API 站12月3日公告计划撤下 Vertex',
    'api.apinebula.ai': '暂缓｜快照无三款同组，Vertex 紧缺下线公告',
    'packyapi.com': '暂缓｜12月10日外部站点24小时通过率仅19.3%',
    'n1n.ai': '暂缓｜12月10日外部站点24小时通过率仅19.1%',
    'qiankun1688.com': '暂缓｜VT 和 AS 同组三款，站点仅3/48，2万并发仅VT自述',
    'api.aicentos.com': '超限｜最低可计算下游 VT 5.6 倍，普通组不替代',
    'api-cn.zcloudapi.com': '暂缓｜蒸馏及混合线路，公告1至2亿TPM指Kimi',
    'api.beatapi.io': '观察｜按表达式计费，兑率仅自述',
    'b.apiyi.com': '观察｜此子域目录缺三款同组',
    'awsb.cc': '暂缓｜企业组1000 RPM，关联站合并计算',
    'biezou.com': '暂缓｜企业组1000 RPM，关联站合并计算',
    'enterprise.fishxcode.com': '暂缓｜企业组1000 RPM，未见更高档配额',
    'jiangxincang.com': '暂缓｜Carbon 在反重力组，不能借用其他组并发',
    'daliniu.vip': '暂缓｜域龄快照仅39天，兑率有歧义',
    'cf.2api.store': '暂缓｜企业组按次，未覆盖三款，Ultra 组提示勿请求 Argon',
    'hardysapi.com': '暂缓｜Carbon 组名明示波动大',
    'xixiapi.com': '观察｜大客户组可见，兑率自述，服务声明适用范围待核',
    'us.ruiyumaas.com': '暂缓｜大客户组表达式含月份条件，不能沿用旧价',
    'loveaiapi.xyz': '观察｜独享未列量化配额，缺可信兑率',
    'api.modbapi.com': '观察｜三款同组 Vertex 无公开倍率，缺稳定性样本',
    'a6api.vip': '观察｜多组缺倍率，默认组输入输出相同需复核',
    'tokenreply.com': '观察｜官方组缺公开倍率，兑率有冲突标志',
    'api.openlux.ai': exclusion('api.openlux.ai'),
    'api.foxrouter.org': exclusion('api.foxrouter.org'),
}


def data(name):
    return json.loads((D / (name + '.json')).read_bytes())


def safe(value):
    if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')):
        return "'" + value
    return value


def save(name, records):
    path = OUT / (name + '.csv')
    tmp = path.with_suffix('.part')
    with tmp.open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(records[0]))
        w.writeheader()
        for r in records:
            w.writerow({k: safe(v) for k, v in r.items()})
    assert len(list(rows(tmp))) == len(records)
    tmp.replace(path)
    print(name, len(records))


def coverage(x):
    return [{g for t in x.get('targets', []) if t['m'] == m for g in t['groups']} for m in MODELS]


def number(x):
    return Decimal(str(x)) if x is not None and x != '' else None


def text_prices(expr):
    # Accept only a single, unconditional, linear text tier. Image/audio terms are zero here.
    match = re.fullmatch(r'tier\("(?:base|standard)",\s*([^()]+)\)', expr.strip())
    if not match:
        return None
    factors = {}
    for term in match[1].split('+'):
        m = re.fullmatch(r'\s*(p|c|cr|cw|img|ai)\s*\*\s*(\d+(?:\.\d+)?)\s*', term)
        if not m or m[1] in factors:
            return None
        factors[m[1]] = number(m[2])
    return [factors.get(k) for k in ('p', 'c', 'cr', 'cw')] if {'p','c'} <= factors.keys() else None


def pricing(t, g, info, rate):
    sub = t.get('group_price', {}).get(g, {})
    ratio = sub.get('group_ratio', info['ratio'])
    base = sub.get('price', t.get('model_ratio'))
    completion = sub.get('completion_ratio', t.get('completion_ratio'))
    read = sub.get('cache_hits_ratio', t.get('cache_ratio'))
    write = sub.get('cache_creation_ratio', sub.get('create_cache_ratio', t.get('create_cache_ratio', t.get('cache_creation_ratio'))))
    expr = t.get('billing_expr') or ''
    values = None
    if '按次' in g or sub.get('type', t.get('quota_type')) != 0:
        mode = '非按量或类型待核'
    elif expr or t.get('billing_mode') == 'tiered_expr':
        values = text_prices(expr)
        mode = '表达式纯文本' if values else '条件表达式待核'
    elif base and completion and completion != 1:
        unit = number(base) * 2
        values = [unit * number(k) if k is not None else None for k in (1, completion, read, write)]
        mode = '按量因子'
    else:
        mode = '因子待核'
    cash = [None]*4
    if values and ratio and rate:
        cash = [round(v * number(ratio) * number(rate), 8) if v is not None and v > 0 else None for v in values]
    return {'组倍率':ratio,'倍率来源':'逐型号分组' if 'group_ratio' in sub else ('全站分组表' if ratio is not None else '未公开'),
            '计价依据':mode,'原输入因子':base,'原输出因子':completion,'原缓存读因子':read,'原缓存写因子':write,
            '文本输入元每百万':cash[0],'文本输出元每百万':cash[1],'缓存读元每百万':cash[2],'缓存写元每百万':cash[3], '原计费表达式':expr}


def main():
    current = {r['域名']:r for r in rows(OUT/'公网复核.csv')}
    raw = [json.loads(line) for line in (OUT/'catalog.jsonl').open(encoding='utf8')]
    cat = {x['d']:x for x in raw}
    assert len(cat)==len(raw) and set(cat)==scope() and not any(d.endswith('.json') for d in cat)
    for d in NOTES:
        assert scan(d)==cat[d], d
    rates, wallets, stations = [{r['domain']:r for r in rows(T/(name+'.csv'))} for name in ('rate_facts','market_wallet','stations')]
    series = json.loads(gzip.decompress((D/'timeseries.json.gz').read_bytes()))['s']
    intel, owners = data('intel'), data('owner-clusters-v2')['by_domain']
    contacts, enrich = data('station-contacts')['stations'], data('deep-enrichment')['stations']
    att = defaultdict(list)
    for r in rows(T/'attestations.csv'):
        if r['model'] in (*MODELS,''):
            att[r['domain']].append(r)
    counts = Counter()
    details, profiles, screen, signals = [], [], [], []
    for d in [*NOTES, *sorted(set(cat)-NOTES.keys())]:
        x = cat[d]
        sets = coverage(x)
        common = set.intersection(*sets)
        if not sets[0]:
            continue
        counts['Carbon有组'] += 1
        counts['三款同组域名'] += bool(common)
        counts['三款同组数'] += len(common)
        if exclusion(d) and d not in NOTES:
            continue
        n, w, f, s = intel.get(d,{}), wallets.get(d,{}), rates.get(d,{}), stations.get(d,{})
        rank = min((n.get(k) for k in ['tranco_rank','majestic_rank','umbrella_rank'] if n.get(k)), default=None)
        hits = [t for t in series.get(d,[]) if t[1] in (0,1)]
        ms = [t[2] for t in hits if t[2] is not None]
        good = sum(t[1] for t in hits)
        ranked = bool(rank and rank<=500000 and common)
        counts['排名通过且三款同组'] += ranked
        r = f.get('rate_cny') if f.get('rate_grade') in ['L-A','L-B','L-C'] and f.get('rate_flag')=='MULTI_SOURCE' and f.get('conflict_status')=='clean' else None
        ext = max((a for a in att[d] if not a['model'] and a['uptime_24h']), key=lambda a:a['verified_at'],default={})
        ev = {'域名':d,'判断':exclusion(d) or NOTES.get(d,'筛查记录'),'本轮页面':current.get(d,{}).get('复核页'),'公开联络线索':current.get(d,{}).get('联系线索'),'后续各列范围':'历史快照','关联簇':owners.get(d,{}).get('clusterId'),'根域':n.get('root'),
              'Tranco':n.get('tranco_rank'),'Majestic':n.get('majestic_rank'),'Umbrella':n.get('umbrella_rank'),'采集时域龄天':n.get('domain_age_days'),
              '目录时间':x['at'],'目录条目':x['models'],'注册开关快照':x.get('register') if x.get('register') is not None else enrich.get(d,{}).get('registration_enabled'),
              '三款同组数':len(common),'同组名称':' | '.join(sorted(common)),'Carbon所在组':' | '.join(sorted(sets[0])),
              '站点成功':good if hits else None,'站点有效样本':len(hits),'站点中位毫秒':median(ms) if ms else None,
              '站点首样本UTC':hits[0][0] if hits else None,'站点末样本UTC':hits[-1][0] if hits else None,'独立采集状态':s.get('sample_status'),
              '第三方站点来源':ext.get('source_name'),'第三方截至':ext.get('verified_at'),'第三方样本':ext.get('samples'),'第三方24小时百分比':ext.get('uptime_24h'),
              '兑率原值':f.get('rate_cny') or w.get('rate_snapshot'),'兑率级别':f.get('rate_grade'),'兑率标记':f.get('rate_flag') or w.get('rate_flag'),
              '最低充值原快照':w.get('min_topup_cny_snapshot'),'最低充值修订字段':w.get('revised_min_topup_cny'),'最低充值核价字段':f.get('min_topup_cny'),
              '兑率来源摘要':f.get('sha256') or w.get('sha256'),'目录SHA256':x['sha']}
        if ranked:
            screen.append(ev)
        if d in NOTES:
            profiles.append(ev)
        for group in sorted(sets[0]):
            info=x['groups'][group]
            if CAPACITY.search(group+' '+info['blurb']) or BIZ.search(group+' '+info['blurb']):
                signals.append(dict(域名=d,范围='Carbon组',分组=group,三款同组=group in common,日期=x['at'],原文=info['blurb'],来源摘要=x['sha']))
        for date,title,body in x['news']:
            if BIZ.search(title+body) or CAPACITY.search(title+body) or re.search('下线|降级|路由|下架|断供|紧缺|紧张|限流',title+body):
                signals.append(dict(域名=d,范围='站点公告',分组='',三款同组='',日期=date,原文=body or title,来源摘要=x['sha']))
        for src,rec in [('公开简介',enrich.get(d,{})),('联系页',contacts.get(d,{}))]:
            txt=' '.join(str(rec.get(k) or '') for k in ['notice_excerpt','site_subtitle'])
            m=BIZ.search(txt) or CAPACITY.search(txt)
            if m:
                signals.append(dict(域名=d,范围=src,分组='',三款同组='',日期=rec.get('enriched_at') or rec.get('last_seen'),原文=public_text(txt[max(0,m.start()-60):m.end()+70]),来源摘要=sha(json.dumps(rec,sort_keys=True).encode())))
        if d not in NOTES:
            continue
        for t in x['targets']:
            for g in sorted(t['groups']):
                info=x['groups'][g]
                details.append({'域名':d,'范围':'历史目录推算，非实付','本轮判断':ev['判断'],'分组':g,'型号':t['m'],'三款同组':g in common, **pricing(t,g,info,r), '换算兑率':r,
                                '现金实付核验':f.get('cash_paid_verified') or '缺证','组说明':info['blurb'],'目录端点':','.join(t.get('supported_endpoint_types') or []),
                                '目录时间':x['at'],'原始文件':'relay-compare/data/raw/'+d+'.json.gz','目录SHA256':x['sha']})
    for d,part,expected,size in [('api.foxrouter.org','下游专属',None,6),('api.foxrouter.org','gemini-as分组（按量）',0.3,3),('api.foxrouter.org','gemini-ob分组',1.65,3),('relayq.top','批发',0.3,3),('seeinglab.top','【VT',2,3),('qiankun1688.com','【VT',2.5,3),('qiankun1688.com','【AS',2.5,3),('api.aicentos.com','尊享版',5.6,3)]:
        vals=[v['组倍率'] for v in details if v['域名']==d and (v['分组']==part if part.startswith('gemini-') else part in v['分组'])]
        assert vals==[expected]*size,(d,vals)
    assert len(profiles)==len(NOTES)
    assert len(details)==len({(r['域名'],r['分组'],r['型号']) for r in details})
    print(counts)
    for row in signals:
        row['本轮判断'] = exclusion(row['域名']) or NOTES.get(row['域名'], '原文待核')
    for table in (profiles, details, screen, signals):
        table.sort(key=lambda r: bool(exclusion(r['域名'])))
    save('候选对比',profiles)
    save('分组型号快照',details)
    save('排名与三款同组交集',screen)
    save('供货与风险原文',signals)
    missing = [x for x in raw if 'error' in x]
    if missing:
        save('缺原始快照',missing)
    else:
        (OUT/'缺原始快照.csv').write_text('d,error\n', encoding='utf-8-sig')


if __name__ == '__main__':
    main()
