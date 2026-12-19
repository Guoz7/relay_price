"""Reproduce the nine historical comparisons independently of the active RFQ queue."""
import csv,json
from pathlib import Path
from decimal import Decimal as D
root=Path(__file__).resolve().parents[1]
p=root.parent/'procurement-runs/wholesale-gemini-20261212/sourcing-20261212'
web=root/'v2/apps/web/src/pages'
def read(name):
    with (p/name).open(encoding='utf-8-sig') as f:return list(csv.DictReader(f))
def save(name,rows):
    with (p/name).open('w',encoding='utf-8-sig',newline='') as f:csv.writer(f).writerows(rows)
q={r['域名']:r for r in read('九站历史比价输入.csv')}
assert len(q)==9
tests={(r['domain'],r['model']):r for r in json.loads((web/'gemini-evidence.json').read_text('utf8'))['tests']}
allrows=[r for r in read('逐组报价.csv') if r['域名'] in q]
models=['gemini-4-carbon','gemini-4-argon','gemini-3.8-flash']
wide=[['站点','Carbon 输入/输出','Argon 输入/输出','Flash 输入/输出','三款月输入输出小计元（不含缓存）','Carbon样本/通过率/报告延迟','Argon样本/通过率/报告延迟','商务线索','风险与待核','联系线索','性质']]
long=[['站点','型号','分组','输入元/M','输出元/M','读缓存元/M','来源','月输入M','月输出M','月读缓存M','月输入输出元','含读缓存元','样本','通过率%','报告延迟ms','日期','测评来源（未标组）','登录态核验']]
for d,r in q.items():
    costs=[]; prices=[]; bench=[]
    for j,(m,vol) in enumerate(zip(models,[(20,4),(15,3),(50,10)])):
        if j==0:g,price,src=r['Carbon组'],r['Carbon输入输出'],r['Carbon来源']
        else:
            parts=r[['','Argon','Flash'][j]].split(' · ')
            g,price,src=(parts[0],parts[1],parts[-1]) if len(parts)>=4 else ('','','')
        prices.append(price or '待询'); i=o=c=cost=total=''
        if price:
            i,o=map(D,price.split('/'))
            match=[a for a in allrows if a['域名']==d and a['型号']==m and a['原始型号']==m and a['分组']==g and not a['复核原因'] and src.startswith(a['来源']) and D(a['输入元每百万'])==i and D(a['输出元每百万'])==o]
            assert match,(d,m,g,price)
            c=match[0]['缓存读取元每百万'];cost=i*vol[0]+o*vol[1];costs.append(cost)
            if c:total=cost+D(c)*vol[0]
        t=tests.get((d,m),{})
        bench.append(f"{t['samples']}次 / {t['rate']}% / {t['ms']}ms" if t else '缺样本')
        long.append([d,m,g,i,o,c,src or '待询',*vol,vol[0],cost,total,*[t.get(k,'') for k in ['samples','rate','ms','date','url']],'未核实'])
    wide.append([d,*prices,sum(costs) if len(costs)==3 else '缺价不合计',*bench[:2],r['批发信号'],r['风险及待核'],r['联系线索'],'历史人民币价/M，可跨组，未核实批发及登录价'])
save('九站横向对比.csv',wide);save('九站分型号测算.csv',long);save('九站全部分组.csv',[list(allrows[0])]+[list(a.values()) for a in allrows]);print([r[:5] for r in wide]);print(len(allrows))
