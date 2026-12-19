"""Offline review of a single supplier and a single approved delivery scope."""
from decimal import Decimal as D
from math import ceil

from gemini_exclusions import exclusion


def required_load(tpm, tokens, seconds):
    if min(tpm, tokens, seconds) <= 0:
        raise ValueError('positive inputs required')
    return ceil(tpm / tokens), ceil(tpm * seconds / (tokens * 60))


def capacity_bound(reserved, rpm, parallel, tokens, seconds):
    # All limits must apply simultaneously to the same account and token definition.
    if any(x is None for x in (reserved, rpm, parallel, tokens, seconds)):
        return None
    if min(reserved, rpm, parallel) < 0 or min(tokens, seconds) <= 0:
        raise ValueError('invalid limit')
    return min(reserved, rpm * tokens, parallel * 60 * tokens // seconds)


def price_ceiling(row, spec):
    if len(row)<7: return '缺有效价格'
    if row[3] != '人民币展示':
        return '换算待核'
    limits = {m['slug']:m for m in spec['models']}
    for pair, key in zip(row[4:7], ('gemini-4-carbon','gemini-4-argon','gemini-3.8-flash')):
        a,b = map(D,pair.split(' / ')[:2]);m=limits[key]
        if min(a,b)<=0: return '缺有效价格'
        if a>D(str(m['max_input_cny'])) or b>D(str(m['max_output_cny'])):
            return '超过原限价'
    return '展示价在原限价内'


def assess(evidence):
    # Only reviewed positives count. No score can offset a confirmed prohibition.
    if exclusion(evidence.get('domain') or ''):
        return '本轮排除，停止注册与试用'
    if any(evidence.get(k) is False for k in ('region','resale','mapping')):
        return '排除冲突方案'
    if evidence.get('public_health_alert') is True:
        return '本轮排除，停止注册与试用'
    def all_verified(keys):return all(evidence.get(k) is True for k in keys.split())
    if not all_verified('account region access trial_terms'):
        return '试用条件待核' if evidence.get('published') is True else '补证'
    if not all_verified('mapping functionality net_cost'):
        return '仅功能试用'
    if not all_verified('resale margin settlement reserved_scope sustained sla track price compliance budget contract'):
        return '商业与容量待验'
    return '仅已验规模可评审'


def self_test():
    assert required_load(100_000_000,10000,30)==(10000,5000)
    assert capacity_bound(100_000_000,500,5000,10000,30)==5000000
    assert capacity_bound(100_000_000,10000,400,10000,30)==8000000
    assert capacity_bound(None,500,None,10000,30) is None
    assert assess({'published':True,'resale':False})=='排除冲突方案'
    assert assess({'published':True,'account':'未验证'})=='试用条件待核'
    assert assess({'published':False})=='补证'
    complete=dict.fromkeys('account region access trial_terms mapping functionality net_cost resale margin settlement reserved_scope sustained sla track price compliance budget contract'.split(),True)
    assert assess(complete)=='仅已验规模可评审'
    for domain in ('openlux.ai', 'relay.openlux.ai', 'API.FOXROUTER.ORG.', 'foxrouter.org', 'maodouapi.cc'):
        assert assess({**complete, 'domain':domain})=='本轮排除，停止注册与试用'
    assert not exclusion('notopenlux.ai') and not exclusion('foxrouter.org.example')
    assert not exclusion('api.relayrouter.app')
    assert required_load(100_000_000,10000,120)==(10000,20000)
    assert capacity_bound(None,10000,20000,10000,120) is None
    assert assess({**complete,'public_health_alert':True})=='本轮排除，停止注册与试用'
    for key in complete:
        assert assess({**complete,key:None})!='仅已验规模可评审'
    print('capacity, eligibility and evidence omission checks passed')

if __name__=='__main__':self_test()
