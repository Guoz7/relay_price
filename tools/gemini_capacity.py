"""Build an independent-supplier RFQ. Existing archive prices do not imply capacity."""
import csv,json
from gemini_exclusions import exclusion
from pathlib import Path
root=Path(__file__).resolve().parents[1]
p=root.parent/'procurement-runs/wholesale-gemini-20261212/sourcing-20261212'
web=root/'v2/apps/web/src/pages'
rows={r['domain']:r for r in json.loads((web/'gemini-sourcing.json').read_text('utf8'))['rows']}
entries=[
('xixiapi.com','先谈定制','公告接受企业大额定制、高并发独立渠道需求','请确认独立渠道是否覆盖这三款，独享额度和普通组分别怎么计价？'),
('api.aigcbest.top','先谈定制','公告提供指定模型高并发定制及企业大额采购优惠','请分别说明主站和 IFOpen 的供货分组、是否共享上游配额，能给单一客户承诺多少？'),
('us.ifopen.ai','关联比价','与 AIGCBest 同客服，单列价格，不累加容量','向 AIGCBest 一次询问两个入口。'),
('kamiapi.top','先谈定制','公告允许代理申请高并发分组','高并发组是否覆盖 Gemini Ultra 三款，和普通组价差、最低承诺及限额是多少？'),
('api.kksj.org','补充询价','公告提供指定模型高并发定制，缺可比价','请先确认三款的实际型号映射、供货区域和按量价。'),
('api.ekanw.com','补充询价','公告称更高并发可联系客服，缺可比价','可否提供单客户保留配额和三款按量价？'),
('znbcode.com','补充询价','Carbon、Argon 各44次第三方样本，测评未标分组','Ultra、官key、AS 分开报保障值，能否提供同组负载曲线？'),
('wkapi.pro','补充询价','多域名共用联络，价格有吸引力','请给一份不重复计算镜像站的剩余容量及 Flash 价。'),
('maodouapi.cc','历史对照','保留分组价格供历史测算',''),
('aixyushi.com','补充询价','Carbon 第三方44次样本，分组待核','请确认 Gemini 是否单独提供 SLA，充值展示和实际分组费率有何差异？'),
('mxzzz.xyz','先核限制','公告限制部分超高并发行为','我们的商业转售和正常并发负载是否允许？若允许请提供适用的正式商务组。'),
('hardysapi.com','先核限制','现有分组明示波动大','有无稳定专线？请单列故障分钟、切换时间和保障价。'),
('mirgo.top','议价备选','大额优惠，公开参考超预算','企业折后单价与预留费是多少？'),
('api2.apiaqi.com','议价备选','代理标签待核，公开参考超预算','请核对币种、到账比例及企业实际单价。')]
rfq='''您好，我们为下游商业转售采购 Gemini API，希望由贵司一家承接，目标约 1 亿 TPM，可根据真实供货能力和成本上下浮动。请直接报目前能给我们一个客户持续保留的量、短时峰值和可维持时长，以及扩容后的上限和交付日期。低于目标也请报实际值。\n请分别列出 gemini-4-carbon、gemini-4-argon、gemini-3.8-flash 的上游实际型号、可转售授权、分组、区域和三款混跑时共享的总限额。请说明输入、输出、缓存如何计入 TPM，给出 RPM、并发上限及平均请求长度。\n请给最接近 8000 万、1 亿、1.2 亿 TPM 的可交付档位，按人民币每百万 token 列输入、输出、缓存读写价，另列预留费、最低消费、超额价和锁价期。以上为询价参考，不承诺月用量。\n请附同组近期脱敏分钟级吞吐、成功率、429、首字 P95 和故障记录，注明样本量、统计窗口与剩余可售容量。可否提供试用、逐笔账单和双方约定的验收窗口？'''
items=[]; drafts=[]; replies=[]
models=['gemini-4-carbon','gemini-4-argon','gemini-3.8-flash','三款混跑共享总额']
checks={
'xixiapi.com':('https://xixiapi.com/pricing','广场加载受阻，首页称仅服务中国大陆以外，先核地区及商务资格。'),
'api.aigcbest.top':('https://api2.aigcbest.top/','钱多多公开客服 TG @tg456、1218586870 已见。页面带宽和请求总数不能换算成单客 TPM。'),
'kamiapi.top':('https://www.kamiapi.top/pricing','Gemini Ultra ×0.6，标价 $/百万，输入/输出/缓存。Carbon、Argon 2.4/12/0.12，Flash 0.9/4.5/0.09。实付汇率待核，末次重载失败。')}
for d,tier,signal,ask in entries:
    if d in checks:signal='历史线索 · '+signal
    if d=='kamiapi.top':ask+=' 请用一笔实际充值及同组账单解释模型卡和充值展示模式的换算，确认倍率是否已计入。'
    if d=='xixiapi.com':ask+=' 请先确认服务区域及商业转售限制。' 
    r=rows[d]; owner='api.aigcbest.top' if d=='us.ifopen.ai' else d
    carbon=f"{r['group']} · {r['price']} · {r['source']}" if r['price'] else ''
    items.append([tier,d,owner,signal,ask,carbon,r['argon'],r['flash'],r['contact'],r['seen'],'未获同组可分配 TPM 证明',*checks.get(d,('',''))])
    if exclusion(d) or exclusion(owner):
        items[-1][0]='大单排除'
        items[-1][4]=items[-1][8]=''
        items[-1][10]=exclusion(d) or exclusion(owner)
        continue
    if owner!=d:continue
    drafts.append(f"【内部联络 · {d} · {r['contact']}】\n{rfq}\n{ask}")
    for m in models:replies.append([d,tier,m])
def save(name,header,records):
    with (p/name).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(header)
        for row in records:w.writerow(row+['']*(len(header)-len(row)))
save('单家容量采购对比.csv','顺序 域名 统一联系入口 证据与限制 专项问题 Carbon历史参考元每百万 Argon历史参考元每百万 Flash历史参考元每百万 联系方式 联系库日期 容量核实状态 公开核查网址 2026-12-13公开核查'.split(),items)
save('单家容量回报价空表.csv','联系入口 询价方向 型号 供货分组 实际型号 转售许可 区域 TPM口径 保障TPM 峰值TPM 峰值分钟 可扩至TPM 交付日期 共享池编号 RPM 并发 输入元每M 输出元每M 缓存读元每M 缓存写元每M 月预留费 最低消费 超额价 锁价期 实测时间 实测分钟数 成功率 429占比 首字P95ms 证据链接 验收窗口'.split(),replies)
(p/'单家容量询价草稿.txt').write_text('\n\n'.join(drafts),encoding='utf-8-sig')
(web/'gemini-capacity.json').write_text(json.dumps({'rfq':rfq,'leads':[{'domain':a[1],'tier':a[0],'signal':a[3]+(' ｜ 12月13日 · '+a[12] if a[12] else ''),'ask':a[4]} for a in items if not exclusion(a[1]) and not exclusion(a[2])]},ensure_ascii=False),encoding='utf8')
print(len(items),len(drafts),len(replies))

save('卡米公开价核查.csv','核查日期 来源 分组 显示倍率 型号 模型卡输入$/M 模型卡输出$/M 模型卡缓存$/M 充值展示输入$/M 充值展示输出$/M 实付人民币价'.split(),[['2026-12-13',checks['kamiapi.top'][0],'Gemini Ultra','0.6x',model,*([2.4,12,0.12,0.347826,1.7391] if i<2 else [0.9,4.5,0.09,0.130435,0.652174]),'待账单核实'] for i,model in enumerate(models[:3])])

from html import escape
page = """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gemini 单家供货对比</title><style>body{font:15px/1.65 system-ui;color:#17334a;background:#f3f6fa;margin:3% auto;width:94%;max-width:1340px}h1{margin-bottom:0}article,details{border:1px solid #dae1e8;background:white;border-radius:12px;padding:16px;margin:16px 0}b,summary{color:#00675d}summary{cursor:pointer}p{margin:6px 0;overflow-wrap:anywhere}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}aside{background:#edf5fa;padding:10px;border-radius:6px}strong{color:#944210}pre{white-space:pre-wrap;font:inherit}a{color:#075b9f}</style><h1>Gemini 单家供货对比</h1>2026-12-13 · 14 个历史站点 · 12 个待核联系入口 · 0 家已验收 · 单家目标约 1 亿 TPM，可上下浮动<p>历史价为人民币每百万 token 输入 / 输出。三款可用量及高并发分组报价均待供应商确认。关联站点容量单独核实。</p>"""
for row in items:
    tier,d,owner,signal,ask,c,a,f,contact,seen,state,url,note=map(escape,row)
    page+=f'<article><b>{tier}　{d}</b><p>{signal} · {state}</p>'
    if note:page+=f'<p><strong>12 月 13 日核查　{note}</strong> <a href="{url}">来源</a></p>'
    page+='<section>'+''.join(f'<aside><b>{label}</b><br>{price or "待询"}</aside>' for label,price in zip(['Carbon','Argon','Flash'],[c,a,f]))+'</section>'
    if exclusion(d) or exclusion(owner):
        page+='</article>'
        continue
    page+=f'<p>联络　{contact}　{seen}</p><p>专项核实　{ask}</p>'
    if owner==d:page+=f'<details><summary>展开该站询价草稿</summary><pre>{escape(rfq)}\n{ask}</pre></details>'
    page+='</article>'
page+='</html>'
assert page.count('<article>')==14 and page.count('<summary>')==len(drafts)==12 and page.count('12 月 13 日核查')==3
(p/'单家采购离线版.html').write_text(page,encoding='utf8')
