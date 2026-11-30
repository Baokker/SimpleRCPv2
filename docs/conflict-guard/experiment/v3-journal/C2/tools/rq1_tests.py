import json,gzip,random,math,collections,sys
# 复制自 paper/greylock-semantic-conflict/tools/analysis/rq1_tests.py（原文件未修改）。
# 仅改动输入路径：P4 从本轮回放读取，P2、P3 与模型无关，仍取原 E1 主实验结果。
RV2='/Users/baokker/.codex/worktrees/greylock/SimpleRCPv2/docs/conflict-guard/experiment/v2/E1-human/main/results.json.gz'
R=sys.argv[1] if len(sys.argv)>1 else '/Users/baokker/.codex/worktrees/greylock/SimpleRCPv2/docs/conflict-guard/experiment/v3-journal/C2/round-1/P4/results.json.gz'
dv=json.load(gzip.open(RV2)); dv4=json.load(gzip.open(R)); P=dict(dv['policies']); P['P4']=dv4['policies']['P4']
def correct(o,mode):
    if o['truth']=='lock':
        return o['decision']=='lock' if mode=='strict' else (not o['escaped'])
    if mode=='strict': return not o['overblocked']
    return (not o['overblocked']) and o['decision']!='warn'
def table(pol):
    return {g['id']:(g['relationGroupId'],g['outcome']) for g in P[pol]['groups']}
T={p:table(p) for p in ['P2','P3','P4']}
ids=sorted(T['P4'])
# sanity: safe warn count
print('P4 safe decisions', collections.Counter(o['decision'] for _,o in T['P4'].values() if o['truth']!='lock'), 'overblocked', sum(o['overblocked'] for _,o in T['P4'].values() if o['truth']!='lock'))
def ba(pol,mode,sel):
    c=[correct(T[pol][i][1],mode) for i in sel if T[pol][i][1]['truth']=='lock']
    s=[correct(T[pol][i][1],mode) for i in sel if T[pol][i][1]['truth']!='lock']
    return (sum(c)/len(c)+sum(s)/len(s))/2
def binom_p(b,c):
    n=b+c; k=min(b,c)
    if n==0: return 1.0
    p=sum(math.comb(n,i) for i in range(0,k+1))/2**n*2
    return min(1.0,p)
groups=collections.defaultdict(list)
for i in ids: groups[T['P4'][i][0]].append(i)
gkeys=sorted(groups)
rng=random.Random(20261129)
for other in ['P2','P3']:
    for mode in ['strict','effective']:
        out=[]
        for cls in ['lock','allow']:
            b=c=0
            for i in ids:
                o4=T['P4'][i][1]; oo=T[other][i][1]
                if (o4['truth']=='lock')!=(cls=='lock'): continue
                x=correct(o4,mode); y=correct(oo,mode)
                if x and not y: b+=1
                if y and not x: c+=1
            out.append(f"{cls}: GL-only {b}, {other}-only {c}, p={binom_p(b,c):.3g}")
        diff=ba('P4',mode,ids)-ba(other,mode,ids)
        boots=[]
        for _ in range(10000):
            sel=[i for k in (rng.choice(gkeys) for _ in gkeys) for i in groups[k]]
            try: boots.append(ba('P4',mode,sel)-ba(other,mode,sel))
            except ZeroDivisionError: pass
        boots.sort(); lo=boots[int(0.025*len(boots))]; hi=boots[int(0.975*len(boots))]
        print(f"P4 vs {other} {mode}: BA diff {diff*100:.1f} pp, 95% cluster-bootstrap CI [{lo*100:.1f}, {hi*100:.1f}];", '; '.join(out))
print('groups',len(gkeys))
