from pathlib import Path
from gemini_acceptance import assess, price_ceiling, required_load
import json, collections
import csv
from decimal import Decimal as D
from PIL import Image,ImageDraw,ImageFont
from functools import lru_cache
root=Path(__file__).resolve().parents[2]/'procurement-runs/wholesale-gemini-20261212/sourcing-20261212'
def load(n):
 with (root/(n+'.csv')).open(encoding='utf-8-sig') as f:return list(csv.reader(f))[1:]
s=load('16站采购统计-1213'); q=load('同组价格与预算-1213'); assert len(set(r[1] for r in s))==16
assert [sum(int(r[j])>0 for r in s) for j in range(3,7)]==[8,4,5,4]
assert len(set((r[0],r[1]) for r in q))==sum(int(r[6]) for r in s)==6
for r in q:
 v=[(D(c.split(' / ')[0])*5+D(c.split(' / ')[1]))*720000 for c in r[4:7]]
 assert round(sum(v)/3,2)==D(r[7]) and round(sum(x*w for x,w in zip(v,[5,3,2]))/10,2)==D(r[8])
assert all(r[-3:]==['未验证','未取得','暂停'] for r in s)
navy='#122E47';teal='#006D69';muted='#435E70';red='#A83D26';pages=[]
@lru_cache(None)
def font(z,b):return ImageFont.truetype('msyhbd.ttc' if b else 'msyh.ttc',z)
def put(x,y,t,z=29,col=navy,b=False,width=None):
 f=font(z,b);t=str(t);w=f.getlength(t);assert w<=(width or 1510-x)+1,(t,w,width);d.text((x,y),t,font=f,fill=col,anchor='lt')
def page(title,sub):
 global d
 i=Image.new('RGB',(1600,2100),'white');pages.append(i);d=ImageDraw.Draw(i);d.rectangle((0,0,1599,15),fill=teal)
 put(90,75,'GEMINI     /     采购审查                                      2026.12.13',28,teal,True);put(90,151,title,59,navy,True);put(90,254,sub,30,muted);d.line((90,1985,1510,1985),fill='#C3D3DB',width=2);put(90,2020,'公开页面与历史档案复核     /     未询价 · 未付款',25,muted);put(1390,2020,f'0{len(pages)} / 07',25,teal,True)
def heading(y,t):put(90,y,t,39,teal,True)
def row(y,h,vals,widths,idx,z=28):
 x=90;assert sum(widths)==1420;d.rectangle((x,y,1510,y+h-2),fill=navy if idx==0 else ('#EFF5F7' if idx%2 else '#F8FAFA'))
 for t,w in zip(vals,widths):
  lines=t.split('|');assert len(lines)*(z+12)<=h
  for j,part in enumerate(lines):put(x+17,y+(h-len(lines)*(z+12))//2+6+j*(z+12),part,z,'white' if not idx else navy,idx==0 or x==90,w-32)
  x+=w
page('暂缓大额采购','单家承接约 1 亿 TPM，可上下浮动。只统计能核实的型号、价格和供货证据。')
for j,(val,cap) in enumerate([('16 家','本轮核查站点'),('4 家','三款同组有价'),('3 家','人民币展示可比'),('0 家','通过供货验收')]):
 x=90+j*360;d.rounded_rectangle((x,345,x+338,553),18,fill='#FFF0E9' if j==3 else '#EAF4F3');put(x+24,381,val,57,red if j==3 else teal,True);put(x+24,482,cap,29)
heading(633,'为什么还不能下单')
for i,(a,b) in enumerate([('供货量','未取得单客持续配额、峰值时长或可核实的扩容计划。'),('真实成本','没有同组充值、用量和扣费对账，缺少下游售价，无法判定毛利。'),('转售与稳定性','未取得明确转售许可，也没有相同分组持续负载下的成功率和延迟。')]):
 put(90,723+83*i,a,31,navy,True);put(390,723+83*i,b,30)
heading(1025,'四家可比到哪一步')
for j,v in enumerate([['站点','已知证据','影响采购的缺口'],['Hardys','全能组报价最低','企业通用档 100 万 TPM，仅为目标的 1%。|允许申请提升，未见承诺上限。'],['快跑','公开价与历史输入输出价一致','公告称资源紧张，未披露可分配量。|历史价已含组倍率，避免重复乘 2。'],['毛豆','本轮排除，停止注册与试用','Carbon 状态 0%，Flash 20%。|仅保留历史比价，不进入采购候选。'],['卡米','同组有两种价格展示','展示数字相差约 6.9 倍。|实付换算待核，暂不参与人民币排名。']]):row(1115+j*135,135,v,[180,460,780],j,27)
put(90,1850,'本轮无站点建议注册。仅有报价或高并发宣传，缺少稳定线路与单客可用量依据。',28,muted);put(90,1910,'第 2 页看预算，第 3–4 页查各站，第 5–7 页看验收标准、吞吐和判定依据。',28,muted)
page('三款同组报价与预算','每百万 token 依次列输入 / 输出 / 缓存读取。未列表示页面缺价。金额均为展示口径。')
names={'hardysapi.com':'Hardys','maodouapi.cc':'毛豆','kuaipao.pro':'快跑','kamiapi.top':'卡米'}
cn=sorted([r for r in q if r[3]=='人民币展示'],key=lambda r:D(r[8]));assert len(cn)==5
heading(350,'人民币展示价    /    毛豆仅留作比价，已排除')
for j,v in enumerate([['站点与分组','Carbon','Argon','3.8 Flash','月费（万元）']]+[[names[r[0]]+'|'+r[1].replace('Gemini 全能（波动大）','全能（波动大）'),*r[4:7],str(D(r[8])/10000)] for r in cn]):row(440+125*j,125,v,[255,315,315,330,205],j,25)
heading(1260,'卡米 Gemini Ultra    /    美元额度展示，实付人民币待核')
for j,v in enumerate([['口径','Carbon','Argon','3.8 Flash']]+[[r[2][-3:] if '模型卡' in r[2] else '充值展示',*r[4:7]] for r in q if r[0]=='kamiapi.top']):row(1340+92*j,92,v,[190,410,410,410],j,24)
for j,t in enumerate(['月费假设为连续 30 天平均每分钟 1 亿 token，共 4.32 万亿 token。','Carbon、Argon、Flash 分别占 50%、30%、20%，各型号输入与输出为 5 比 1。','每款月费等于该款 token 总量除以百万，再乘以（5 × 输入价 + 输出价）÷ 6。','未计缓存、保底或附加费。若平均负载为目标的 10%，线性用量费为表中金额的十分之一。','卡米两行属于同一组。快跑的官方展示与历史档案一致，尚无本轮实扣证明。']):put(90,1680+j*58,t,27,muted)
notes=['首页有服务地区声明，适用资格待核。|历史价格未计入本轮。','注册触发人机验证，未核实登录价。|实际入口 api2.aigcbest.top。','来源权限拦截。与钱多多共用客服，|容量不得重复相加。','统一认证域名受阻。公开价可查，|模型卡与充值展示换算待核。','注册页及价格页空白。首页通用倍率|缺少与目标型号的对应关系。','12 条按次及 1 条按量别名另存。|实际映射待核，排除出可比组。','公开广场未找到 Argon。|浏览器限制代填，未注册。','只查到 Carbon。美元额度换算待核，|密码长度上限与已存方案冲突。','本轮排除。此前 Carbon 状态 0%。|反重力组 Flash 状态 20%，延迟 8.12 秒。','仅查到 Carbon，动态档位待核。|卡片吞吐无法说明单客容量。','注册页触发图形验证。历史公告有|高并发限制，适用范围待核。','全能和 Vertex 组均有波动提示。|企业通用档 500 RPM、100 万 TPM。','仅查到 Carbon，两个组显示同价。|额度赠送与专属倍率另有条件。','价格页触发安全验证，迁移页超时。|历史报价未计入本轮。','旧登录档案与当前公开价交叉核对。|公开赠金 0.2 美元额度，未验到账。','首页超时。历史登录档案有三款报价，|当前公开价未核实。']
for n in range(2):
 page('逐站证据     /     '+('01 – 08' if not n else '09 – 16'),'三列数字为当前可核实的公开按量分组数。横线表示未核实，不能据此断言缺货。')
 for j in range(9):
  if not j:v=['站点域名','Carbon','Argon','Flash','三款同组','本轮证据与限制']
  else:
   k=n*8+j-1;r=s[k];v=[r[1],*[t if t!='0' else '—' for t in r[3:7]],notes[k]]
  row(355+j*150,150,v,[290,130,120,115,155,610],j,24)
 for j,t in enumerate(['范围为原 14 家加快跑与 XCode。统计单位是站点，未核实各站上游是否独立。','本轮未完成供应商登录验收。快跑与 XCode 有旧登录档案，均缺配套消费日志截图。','来源为 12 月 13 日浏览器核查记录和本地历史档案。域名用于定位，报价可能随时间变化。']):put(90,1770+j*62,t,26,muted)
spec=json.loads((root.parent/'runs/proc-20261211T175000Z-681db003/stage-0/rfq-spec.json').read_text(encoding='utf8'))
assert all(price_ceiling(r,spec)=='展示价在原限价内' for r in cn)
assert not any(any(r[3:]) for r in load('单家容量回报价空表'))
page('采购验收标准    /    建议稿','先定义交付范围。只认同一供应商、实际可用的账号和约定分组。每一项都要能回查。')
for j,(title,lines) in enumerate([
('01    公开初筛  ·  选出值得试的线路', ['注册前先查目标型号运行状态。严重异常且缺稳定线路证据时停止推进，低价不能抵消。','同组三款便于比较。同一家分组交付也可评估，需逐组核算并说明是否共享配额。','原单价上限按每百万输入 / 输出计。前两款 12 / 60 元，Flash 5 / 25 元。']),
('02    功能试用  ·  证明拿到的服务能用', ['核准服务地区、试用条件、账号分组和余额。逐款查订单型号、真实路由与可追溯用量。','验证原生请求、流式结束、工具调用、缓存和错误返回。记录请求 ID、响应与扣费。','模型自报名称、目录条目和 HTTP 200 均无法单独证明实际型号。']),
('03    商业核算  ·  确认转售权和可持续成本', ['核对签约与收款主体、转售范围、数据留存、退款、停服与调价条款。明确禁售则排除。','按充值实付、到账额度、逐笔扣费和退款对账。拆分输入、输出、缓存读写与上下文档。','计入保底和预留费后对照下游净收入。缺实扣、售价或锁价条件时，毛利仍待核。']),
('04    规模验收  ·  只能按验证过的规模评审', ['区分保留量、峰值和可扩容量。三款混跑须有共享总限额、交付日与供应商认可的验收窗口。','核实同组负载记录和实测，分开报告重试、429、超时、首字延迟、成功率和中断。','低于目标仍可按实测量评估。未经验证的扩容计划不能算成今天可交付的容量。'])]):
 y=345+j*380;heading(y,title)
 for t,line in enumerate(lines):put(90,y+82+t*70,line,28)
put(90,1890,'未核实保留为未知。已证实的型号替换、地区冲突或禁止转售会排除相应交付方案。',27,red)
page('按采购目标核算吞吐与风险','以每分钟合计 1 亿 token 为参考。请求大小、时长与计数规则改变时，须同步重算。')
heading(350,'每分钟请求数和平均在途并发')
for j,tokens in enumerate([0,2000,10000,50000]):
 if j:
  rpm,c=required_load(100000000,tokens,30);v=[f'{tokens:,}',f'{rpm:,}',f'{c:,}',f'{required_load(100000000,tokens,60)[1]:,}']
 else:v=['每请求 token','所需 RPM','平均耗时 30 秒','平均耗时 60 秒']
 row(435+j*95,95,v,[350,310,380,380],j,29)
for j,t in enumerate(['平均并发按 RPM × 平均占用秒数 ÷ 60 计算，未留峰值余量。','有效上限由保留 TPM、RPM 和并发三者中最先触顶的一项决定。','Hardys 公示企业上限 100 万 TPM、500 RPM。按每次 1 万 token，仅比较这两项时 TPM 先触顶。','原项目的 5 请求并发测试只用于初步检查。真实规模需要单独约定测试窗口与费用。']):put(90,868+j*70,t,28,navy)
heading(1190,'哪些数字目前不能用来判合格')
for j,t in enumerate(['原规格参考值为 30 天可用率至少 97%、中位延迟至多 3.5 秒，未确认为本次合同承诺。','5 条第三方测评记录合计 219 个样本，报告延迟 4.6–9 秒。缺分组与统计口径，无法直接判定。','建议试验覆盖高峰与低谷，按分钟存样。首字和全程分开算，首轮失败和重试恢复分开算。','连续 30 天的可用率不能从短测推导。实测前约定允许的 429、错误率、P95 和恢复时间。','Google 的 Flash 首发优惠截至 2026-12-31。中转商次年价格、锁价和退余额条款待核。','原每站 50 元试点预算为历史计划，未发生充值。询价按要求暂停。']):put(90,1290+j*100,t,27,navy)
put(90,1910,'来源   Google Gemini API 官方指南 · What’s new in Gemini 3.8 Flash · Pricing',25,muted)
assert [r[1] for r in s]=='xixiapi.com api.aigcbest.top us.ifopen.ai kamiapi.top api.kksj.org api.ekanw.com znbcode.com wkapi.pro maodouapi.cc aixyushi.com mxzzz.xyz hardysapi.com mirgo.top api2.apiaqi.com kuaipao.pro api.xcode.best'.split()
hist=load('16站历史报价取证')
quick=next(r for r in cn if r[0]=='kuaipao.pro')
h=[r for r in hist if r[1]==quick[0] and r[4]==quick[1] and r[3]=='standard']
assert len({r[0][:10] for r in h})==11 and len(h)==102
for m,pair in zip(spec['models'],quick[4:7]):
 rows=[r for r in h if r[2]==m['slug']]
 assert len({r[7] for r in rows})==len(rows)==34 and all(list(map(D,r[5:7]))==list(map(D,pair.split(' / ')[:2])) for r in rows)
register=[]
for r,note in zip(s,notes):
 quotes=[v for v in q if v[0]==r[1]]
 assert len({v[1] for v in quotes})==int(r[6])
 stage=assess({'published':bool(quotes),'public_health_alert':r[1]=='maodouapi.cc'})
 status=price_ceiling(quotes[0],spec) if quotes else ('部分型号有价' if int(r[3]) else '缺可比价')
 assert all(price_ceiling(v,spec)==status for v in quotes)
 if stage=='试用条件待核':
  stage={'hardysapi.com':'现有波动线路排除','kuaipao.pro':'资源紧张，暂缓','kamiapi.top':'换算与容量待核'}[r[1]]
 register.append([r[1],status,stage,note.replace('|',''),r[15],r[16],'无本轮对账','未通过',r[17]])
assert collections.Counter(r[1] for r in register)=={'展示价在原限价内':3,'换算待核':1,'部分型号有价':4,'缺可比价':8}
assert collections.Counter(r[2] for r in register)=={'现有波动线路排除':1,'资源紧张，暂缓':1,'换算与容量待核':1,'本轮排除，停止注册与试用':1,'补证':12}
page('从公开初筛到交付验收','原规格的单价、供货来源和预算分别核对。任一项缺证，都不能据此认定满足采购要求。')
heading(345,'本轮逐站判定    /    每站只计一次')
for j,v in enumerate([['范围','站点数','目前能确认什么'],['三款人民币展示','3','Hardys、快跑、毛豆共 5 组在原单价上限内。|排除毛豆和 Hardys 现有波动线路。快跑暂缓。'],['三款换算待核','1','卡米两种显示属于同一组。需核实充值订单、|实际到账及同组扣费，再折成人民币。'],['部分型号有价','4','ZNB、WKAPI、玉石、Mirgo 有 Carbon 报价。|可保留为单款线索，仍缺完整组合。'],['缺本轮可比价','8','含 Xixi 和钱多多。缺价原因逐家见第 3–4 页。|保留待核，不能推断已拒绝供货。']]):row(425+j*118,118,v,[345,165,910],j,27)
heading(1080,'价格证据的边界')
for j,t in enumerate(['快跑 gemini 组三款各有 34 份同组快照，跨 11 个 UTC 日期，输入输出与本轮相符。','历史采集算法有变动，未覆盖 30 天。快照不能证明连续可用、锁价或真实成交。','原企业线路上限为官方价的 1.25 倍，AI Studio 池为 0.75 倍。线路和同档比值均待验。','毛豆反重力组截图仅作风险提示。未将状态值当作 default 或 cursor 组的实测成功率。']):put(90,1165+j*66,t,27)
heading(1480,'建议写入验收单的判定方法')
for j,t in enumerate(['错配型号和无法解释的净扣费均须为零。每笔核对请求、用量、扣费和退款，按约定取整。','按 8,000 万、1 亿、1.2 亿 TPM 分档评估。先约定计数范围、持续时间与峰值窗口。','每分钟只计去重后的成功交付量。首轮成功率以全部原始请求为分母，含限流与超时。','持续窗口逐分钟核对约定保底，峰值另验。仅通过较低档时，只按已验档位计算收益。','以上为建议。当前 16 站均缺单客可交付量、实际成本对账和明确转售许可。']):put(90,1570+j*72,t,27,red if j==4 else navy)
assert len(pages)==7
with (root/'逐站采购验收-1213.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow('域名 三款初筛 试用进度 逐站依据 单客容量 转售许可 实扣 采购验收 询价'.split());w.writerows(register)
pages[0].save(root/'Gemini采购验收标准与逐站复核-1213.pdf',save_all=True,append_images=pages[1:],resolution=155,quality=94)
pages[4].save(root/'采购验收标准-1213.png')
print('validated',len(s),len(q),len(pages))
