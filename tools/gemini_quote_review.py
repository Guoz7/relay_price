"""Reconcile saved procurement quotes without overwriting supplier responses."""
import csv
import re
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / 'procurement-runs/wholesale-gemini-20261212/sourcing-20261212'
MODELS = ('gemini-4-carbon','gemini-4-argon','gemini-3.8-flash')


def read(name):
    with (ROOT / name).open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def main():
    sites = read('单家容量采购对比.csv')
    ledger = read('采购注册验收.csv')
    assert len(sites) == len(ledger) == len({r['站点'] for r in ledger}) == 14
    assert {r['域名'] for r in sites} == {r['站点'] for r in ledger}
    assert len({r['联系入口'] for r in ledger}) == 13
    rows = []

    def quote(site, model, group, kind, unit, a='', b='', cache='', source=''):
        costs = [''] * 4
        if a != '' and b != '':
            # Minutes in 30 days times million tokens/minute. No cache or fees.
            weighted = (Decimal(str(a))*5 + Decimal(str(b))) / 6
            costs = [round(weighted * 43200 * t, 2) for t in (10,80,100,120)]
        rows.append([site, model, group, kind, unit, a, b, cache, *costs, source])

    for site in sites:
        for model, key in zip(MODELS, ('Carbon','Argon','Flash')):
            text = site[key+'历史参考元每百万']
            if not text:
                quote(site['域名'],model,'','历史缺价','')
                continue
            group, rest = text.split(' · ',1)
            match = re.match(r'([\d.]+)\s*/\s*([\d.]+)',rest)
            assert match, text
            quote(site['域名'],model,group,'历史参考','人民币参考',*match.groups(),source=text)
    for r in read('卡米公开价核查.csv'):
        for prefix in ('模型卡','充值展示'):
            quote('kamiapi.top',r['型号'],r['分组'],'12-13公开'+prefix,'页面美元额度待核',r[prefix+'输入$/M'],r[prefix+'输出$/M'],r.get(prefix+'缓存$/M',''),r['来源'])
    for group, prices in [('ultra',(2.8,14,0.525,2.625)),('官key',(6,30,1.5,7.5)),('as',(14,70,2.625,13.125))]:
        for model, pair in zip(MODELS[::2],(prices[:2],prices[2:])):
            quote('znbcode.com',model,'znb-gemini-'+group,'12-13公开广场','人民币展示',*pair,source='https://znbcode.com')
    for r in read('补充公开核价.csv') if (ROOT/'补充公开核价.csv').exists() else []:
        assert r['型号'] in MODELS
        quote(r['站点'], r['型号'], r['组别'], r['证据'], r['单位'],r['输入'],r['输出'],r['缓存读'],r['来源'])
    with (ROOT/'单型号月成本情景.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['站点','单独使用型号','组别','证据','计价单位','输入每百万','输出每百万','缓存读每百万',*[f'{n}万TPM月费用_30天输入输出5比1无缓存无附加费' for n in (1000,8000,10000,12000)],'来源'])
        writer.writerows(rows)
    groups = {}
    for site, model, group, evidence, unit, a, b, cache, *tail in rows:
        if not evidence.startswith('12-13'):
            continue
        bucket = groups.setdefault((site,group,evidence,unit),{})
        assert model not in bucket
        bucket[model] = (Decimal(str(a)),Decimal(str(b)),cache)
    with (ROOT/'单家同组三款成本.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['站点','分组','证据','计价单位','缺失型号','混合每百万成本','月均1000万TPM','月均8000万TPM','月均1亿TPM','月均1.2亿TPM','情景假设','容量'])
        for key, rates in groups.items():
            missing = [m for m in MODELS if m not in rates]
            costs = [''] * 5
            if not missing:
                # Equal volume per model. Never add separate providers or different groups.
                avg = sum(5*a+b for a,b,_ in rates.values()) / 18
                costs = [round(avg,6),*[round(avg*43200*t,2) for t in (10,80,100,120)]]
            writer.writerow([*key, ', '.join(missing), *costs,'各款占总token三分之一，输入输出5比1，30天无缓存，不含附加费用','单客可分配量未验证'])
    print(len(rows),'rows. Unresolved:',[r['站点'] for r in ledger if '待回报' in r['进度']])


if __name__ == '__main__':
    main()
