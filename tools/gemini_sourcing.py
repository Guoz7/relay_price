"""Reconcile archived Gemini procurement evidence without contacting suppliers."""
import csv, gzip, json, math, re
from collections import defaultdict, Counter
from pathlib import Path
from gemini_exclusions import exclusion

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT/'data'
BASE = ROOT.parent/'procurement-runs/wholesale-gemini-20261212'
RUN = BASE/'runs/proc-20261211T175000Z-681db003'
OUT = BASE/'sourcing-20261212'
OUT.mkdir(exist_ok=True)
WEB = ROOT/'v2/apps/web/src/pages'

def load(p):
    return json.loads(p.read_text(encoding='utf-8-sig'))

def save(name, header, rows):
    with (OUT/name).open('w', encoding='utf-8-sig', newline='') as f:
        w=csv.writer(f); w.writerow(header)
        for row in rows:
            w.writerow(["'"+v if isinstance(v,str) and v.lstrip().startswith(('=', '+', '-', '@')) else v for v in row])

bundle=load(RUN/'inputs/frozen-bundle.json')
spec=load(RUN/'stage-0/rfq-spec.json')
models=[m['slug'] for m in spec['models']]
carbon=models[0]
contacts=load(DATA/'station-contacts.json')['stations']
notes=load(DATA/'deep-enrichment.json')['stations']
with gzip.open(DATA/'timeseries.json.gz') as f:
    series=json.load(f)['s']
tests={r['domain']:r for r in load(WEB/'gemini-evidence.json')['tests'] if r['model']==carbon}
quotes=defaultdict(lambda:defaultdict(list))
for m in models:
    for q in bundle['market_quotes'][m]:
        quotes[q['domain']][m].append(q)
history=defaultdict(list)
with gzip.open(DATA/'history/20261208T014305.json.gz') as stream:
    for key,v in json.load(stream)['q'].items():
        parts=key.split('|')
        if len(parts)==3 and parts[1] in models and v[0]=='token' and v[1] and v[2] and min(v[1:3])>0 and v[1]!=v[2] and parts[2] in ('standard','promo'):
            history[parts[0],parts[1],v[-1]].append((parts[2],v[1],v[2]))
# Later evidence is separate from the frozen market snapshot, never silently averaged.
extra={}
for path in sorted((RUN/'stage-2.5').glob('*/supplier-view.md')):
    for line in path.read_text(encoding='utf8').splitlines():
        if not line.startswith('| `gemini-') or '`True`' not in line: continue
        col=[v.strip(' `') for v in line.split('|')]
        if col[1] not in models or len(col[6].split(' / '))!=3: continue
        i,o,c=col[6].split(' / ')
        extra[path.parent.name,col[1]]=(col[5],float(i),float(o),None if c=='None' else float(c),'登录取证 12-12', '37.5' if 'model_ratio=37.5,' in line else '')
extra['znbcode.com',carbon]=('znb-gemini-ultra',2.8,14,None,'公开广场 12-12','')
extra['aixyushi.com',carbon]=('充值展示·分组待核',3.2,16,0.24,'公开广场 12-12','')
labels={'qq_groups':'QQ群','qq_accounts':'QQ','wechat':'微信','emails':'邮箱','telegram':'TG','discord':'Discord'}
supp={r['domain']:r for r in load(BASE/'live_b2b_enriched.json')['stations']}
leads=[]; details=[]
for group,i,o in [('官key',6,30),('AS',14,70)]:
    details.append(['znbcode.com',carbon,carbon,group,'token',i,o,None,None,'','','','公开广场 12-12','2026-12-12'])
for d in sorted(set(quotes)|set(tests)|{k[0] for k in extra}):
    s=bundle['stations'].get(d,{})
    c=contacts.get(d,{}); b=c.get('business',{})
    ids=[f'{label} {v}' for k,label in labels.items() for v in c.get(k,[]) if isinstance(v,str) and v.strip()]
    if d=='aixyushi.com': ids.insert(0,'QQ 806401539')
    live=supp.get(d,{})
    for k in ['telegram','discord']:
        ids.extend(f'{labels[k]} {v}' for v in live.get('contacts',{}).get(k,[]) if v.startswith(('https://t.me/','https://discord.gg/')))
    ids=list(dict.fromkeys(v for v in ids if not re.search(r'authKey=|CScCuSInCc|[?&]token=|<|>',v,re.I)))
    text=' '.join(str(x or '') for x in (c.get('notice_excerpt'),notes.get(d,{}).get('notice_excerpt'),s.get('notice_excerpt')))
    text+=' '+re.sub('<[^>]+>',' ',str(live.get('notice_preview') or '')+' '+str(live.get('about_preview') or ''))
    signal=re.search(r'.{0,12}(?:大额采购|批量采购|批发价|代理合作|代理加盟|大客户优惠|大客户折扣|高并发(?:免费)?定制|量大优惠|大额优惠).{0,22}',text)
    business=signal.group().strip() if signal else ('代理标签待核' if b.get('agency_wholesale') else '')
    warn=[]
    if d=='api.988665.xyz' or re.search('禁止转售|不得转售|禁止二次销售|不得转借/出售',text):warn.append('限制转售')
    if b.get('self_use_or_demo'):warn.append('自用或演示标签待核')
    if s.get('is_flagged'):warn.append('站点风险标记')
    if d=='aixyushi.com':warn.append('仅承诺 GPT 稳定，旧 Carbon 价 1.6/8')
    if d=='mxzzz.xyz':warn.append('促销，原采购轨道未纳入')
    if s.get('rate_expired'):warn.append('汇率过期')
    points=[p for p in series.get(d,[]) if p[1] in (0,1) and p[0]<'2026-12-10']
    ms=sorted(p[2] for p in points if p[1] and p[2] and p[2]>0)
    count=len(points); ok=sum(p[1] for p in points); days=len({p[0][:10] for p in points})
    p95=ms[math.ceil(len(ms)*.95)-1] if ms else None
    offer=None; present=[]; refs=[]; within=[]
    for m in models:
        valid=[]
        for q in quotes[d][m]:
            i,o=q['input_cny'],q['output_cny']
            reason=''
            if q['kind']!='token':reason='按次另列'
            elif q['raw_model_alias_mismatch'] or q['raw_model_name']!=m:reason='别名待核'
            elif q['is_free'] or q['lane']=='welfare':reason='福利'
            elif not i or not o or min(i,o)<=0:reason='缺有效单价'
            elif i==o:reason='平价待核'
            elif set(q['channel_tags']) & set(spec['compliance']['banned_channel_tags']):reason='渠道标签需复核'
            if not reason: valid.append((q['group_name'],i,o,q['cache_cny'],'公开快照 12-10',q['lane']))
            details.append([d,m,q['raw_model_name'],q['group_name'],q['kind'],i,o,q['cache_cny'],q['call_cny'],q['lane'],','.join(q['channel_tags']),reason,'公开快照 12-10',s.get('fetched_at')])
        for group in sorted({q['group_name'] for q in quotes[d][m] if q['group_name']}):
            linked=[q for q in quotes[d][m] if q['group_name']==group]
            if any(q['kind']!='token' or q['raw_model_name']!=m or q['raw_model_alias_mismatch'] or q['is_free'] or q['lane']=='welfare' or set(q['channel_tags']) & set(spec['compliance']['banned_channel_tags']) for q in linked):continue
            if any(q['input_cny'] or q['output_cny'] for q in linked):continue
            for lane,i,o in history.get((d,m,group),[]):
                valid.append((group,i,o,None,'历史 12-08 '+lane,lane))
                details.append([d,m,m,group,'token',i,o,None,None,lane,','.join(linked[0]['channel_tags']),'','历史 12-08','2026-12-08'])
        if (d,m) in extra:
            g,i,o,cache,src,flag=extra[d,m]
            if d=='i.orangepie.org':
                details.append([d,m,m,g,'call',None,None,None,i,'','','按次另列',src,'2026-12-12'])
                refs.append(''); continue
            details.append([d,m,m,g,'token',i,o,cache,None,'','',flag,src,'2026-12-12'])
            if m==carbon and flag:warn.append('登录组倍率异常')
            valid=[] if flag else [extra[d,m]]
        req=spec['models'][models.index(m)]
        eligible=[v for v in valid if v[1]<=req['max_input_cny'] and v[2]<=req['max_output_cny']]
        if eligible: within.append(m)
        best=min(eligible or valid,key=lambda v:v[1]*req['monthly_input_m']+v[2]*req['monthly_output_m'],default=None)
        if best: present.append(m)
        if m==carbon: offer=best
        refs.append(f'{best[0]} · {best[1]:g}/{best[2]:g} · 缓存 {best[3] if best[3] is not None else "待核"} · {best[4]}' if best else '')
    g,i,o,cache,src,lane=offer or ('',None,None,None,'缺可比报价','')
    if lane=='caveat':warn.append('特殊分组')
    t=tests.get(d,{})
    limit=spec['models'][0]
    fits=bool(offer and i<=limit['max_input_cny'] and o<=limit['max_output_cny'])
    if offer and not fits:warn.append('超原限价，另议')
    if not ids:warn.append('缺直接联系线索')
    if not offer:warn.append('需补同型号按量报价')
    if s.get('status')!='active':warn.append('快照活跃状态待核')
    if '限制转售' in warn or b.get('self_use_or_demo') or s.get('is_flagged'):stage='条款复核'
    elif t and ids and offer:stage='核同组表现'
    elif business and ids:stage='核批发条件'
    elif t:stage='补价格或联系'
    elif ids and within:stage='补型号实测'
    else:stage='资料待补'
    leads.append(dict(domain=d,cluster=s.get('owner_cluster_id') or '',stage=stage,group=g,price=f'{i:g} / {o:g}' if offer else '',cache=cache,source=src,ceiling=fits,coverage=len(present),contact=' · '.join(ids),seen=c.get('last_seen','')[:10],business=business,notes='；'.join(warn),sample=t.get('samples'),rate=t.get('rate'),delay=t.get('ms'),date=t.get('date',''),n=count,ok=ok,days=days,p95=p95,minimum=s.get('min_topup_cny'),pay=' / '.join(s.get('pay_methods') or []),start=points[0][0] if points else '',end=points[-1][0] if points else ''))
    leads[-1].update(argon=refs[1],flash=refs[2],matched=len(within),proof=t.get('url',''),origin=('站点联系库' if c else '')+(' / 商务补采' if live else '')+(' / 12-12 核页' if d in ('aixyushi.com','mxzzz.xyz','znbcode.com') else ''))
# Shared contact or cluster is a review cue, not proof of shared ownership.
idx=defaultdict(list)
for r in leads:
    for key in [r['cluster'],*r['contact'].split(' · ')]:
        if key:idx[key].append(r['domain'])
for r in leads:
    peers=sorted({d for key in [r['cluster'],*r['contact'].split(' · ')] for d in idx[key]}-{r['domain']})
    r['peers']=', '.join(peers)
order=['核同组表现','核批发条件','补价格或联系','补型号实测','资料待补','条款复核']
leads.sort(key=lambda r:(order.index(r['stage']),not bool(r['price']),-r['matched'],not r['ceiling'],not bool(r['business'] and r['business']!='代理标签待核'),-r['coverage'],-r['days'],r['domain']))
headers='域名 关联簇 下一步 Carbon分组 输入/输出 缓存读取 价格来源 符合原限价 有可比价型号数 联系线索 联系快照日 批发信号 复核事项 Carbon样本 通过率百分比 报告延迟ms 测评日 抓取次数 抓取成功 覆盖天数 抓取P95毫秒 最低充值快照元 支付方式快照 首次采样UTC 末次采样UTC Argon参考 Flash参考 限价内型号数 Carbon测评来源 联系资料来源 共用联系或关联簇域名'.split()
headers+=['询价批次','合并联络到']
queue=[]; seen={}
for r in leads:
    r.update(wave='',owner='')
    if exclusion(r['domain']):
        r.update(stage='大单排除', notes=exclusion(r['domain']))
        continue
    if not r['contact'] or r['stage']=='条款复核':continue
    r['wave']='优先核实' if r['price'] and (r['sample'] or r['business']) else '扩展询价'
    keys=[k for k in [r['cluster'],*r['contact'].split(' · ')] if k]
    owner=next((seen[k] for k in keys if k in seen),None)
    if owner:
        r['owner']=owner; continue
    if any(exclusion(d) for d in r['peers'].split(', ')):
        r.update(wave='', notes='关联已排除入口，需先核实供货独立性')
        continue
    queue.append(r)
    for k in keys: seen[k]=r['domain']
rfq='您好，我们采购用于下游商业转售的 Gemini API，想确认贵站可供货的型号和分组。预计月用量按未缓存输入、输出、缓存读取列出，单位为百万 token。\ngemini-4-carbon  20 / 4 / 20\ngemini-4-argon  15 / 3 / 15\ngemini-3.8-flash  50 / 10 / 50\n可以分型号报价。请注明企业官方或 AI Studio 线路、原生协议、转售许可、备用线路及是否共享上游。请分组报人民币每百万输入、输出、缓存读写、长上下文档、阶梯价、最低承诺和锁价期。\n请附同组近 7 天和 30 天的请求量、可用率、成功率、高峰时段、首字 P50/P95、并发、RPM/TPM、故障和赔付记录，可脱敏。\n能否提供少量试用额度和逐笔账单？请说明开户和手机要求、最低充值、支付方式、实付到账比例、退款、开票及技术支持。'
assert len(headers)==len(leads[0])
save('供应商证据.csv',headers,[r.values() for r in leads])
save('逐组报价.csv','域名 型号 原始型号 分组 计费 输入元每百万 输出元每百万 缓存读取元每百万 按次元 分类 标签 复核原因 来源 采集时间'.split(),details)
metrics=dict(stations=len(bundle['stations']),catalog=len(quotes),carbon=len({q['domain'] for q in bundle['market_quotes'][carbon]}),quotes=sum(map(len,bundle['market_quotes'].values())),priced=sum(bool(r['price']) for r in leads),contact=sum(bool(r['price'] and r['contact']) for r in leads),tested=sum(bool(r['price'] and r['contact'] and r['sample']) for r in leads))
priority=[r for r in queue if r['wave']=='优先核实']
metrics.update(priority=len(priority),queue=len(queue),full=sum(r['matched']==3 for r in leads),reachable=sum(r['matched']==3 and bool(r['contact']) for r in leads))
save('询价队列.csv','批次 域名 联系线索 联系资料来源 核实方向 批发信号 Carbon组 Carbon输入输出 Carbon缓存 Carbon来源 Argon Flash 风险及待核 关联入口'.split(),[[r[k] for k in 'wave domain contact origin stage business group price cache source argon flash notes peers'.split()] for r in queue])
fields='批次 域名 型号 月输入M 月输出M 月缓存读M 输入上限 输出上限 回复日期 原始凭据 分组 线路 转售许可 协议 上下文档 实付输入元每M 实付输出元每M 缓存读元每M 缓存写元每M 阶梯及保底 锁价至 备用上游 统计起止 样本数 高峰成功率 30天可用率 首字P50ms 首字P95ms RPM TPM 并发 赔付 手机要求 试用额度 最低充值元 支付渠道 实付到账比例 退款 开票 技术支持'.split()
save('回价空表.csv',fields,[[r['wave'],r['domain'],m['slug'],m['monthly_input_m'],m['monthly_output_m'],m['monthly_cache_m'],m['max_input_cny'],m['max_output_cny']]+['']*(len(fields)-8) for r in queue for m in spec['models']])
(OUT/'首轮询价草稿.txt').write_text('\n\n'.join(f"【内部联络信息 · {r['domain']} · {r['contact']}】\n{r['domain']} 团队，{rfq}" for r in priority),encoding='utf-8-sig')
assert len(set(r['domain'] for r in leads))==len(leads)
assert not any(r['domain']=='api.988665.xyz' or r['stage']=='条款复核' or not r['contact'] for r in queue)
assert all(len(row)==14 for row in details)
print(metrics,Counter(r['stage'] for r in leads));print([(r['domain'],r['price'],r['matched'],r['business'][:36],r['contact'][:60]) for r in priority])
(WEB/'gemini-sourcing.json').write_text(json.dumps(dict(metrics=metrics,rows=leads,rfq=rfq),ensure_ascii=False,separators=(',',':')),encoding='utf8')

