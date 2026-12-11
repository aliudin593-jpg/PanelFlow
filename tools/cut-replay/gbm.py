import json,numpy as np,sys
D=json.load(open('seam.json'));X=np.array(D['X'],np.float32);Y=np.array(D['Y'],np.float64);G=np.array(D['G']);T=D['tall']
for t in T:t['f']=np.array(t['f'],np.float32)
NB=32
def fit(X,Y,nt=120,depth=3,lr=.12,lam=5):
    qs=[np.unique(np.quantile(X[:,j],np.linspace(0,1,NB+1)[1:-1])) for j in range(X.shape[1])]
    B=np.stack([np.searchsorted(q,X[:,j],side='left') for j,q in enumerate(qs)],1)
    wt=np.where(Y>0,np.sqrt((1-Y).sum()/Y.sum()),1.0);F=np.zeros(len(Y));trees=[]
    for _ in range(nt):
        p=1/(1+np.exp(-F));g=wt*(Y-p);h=wt*p*(1-p)
        node=np.zeros(len(Y),int);tr={}
        for d in range(depth):
            for nd in range(2**d-1,2**(d+1)-1):
                m=node==nd
                if nd and nd not in tr.get('_live',{0}):continue
                best=(1e-6,None);GS=g[m].sum();HS=h[m].sum()
                for j in range(X.shape[1]):
                    b=B[m,j];gg=np.cumsum(np.bincount(b,g[m],NB+1));hh=np.cumsum(np.bincount(b,h[m],NB+1))
                    gain=gg**2/(hh+lam)+(GS-gg)**2/(HS-hh+lam)-GS**2/(HS+lam);ok=(hh>3)&(HS-hh>3);gain=np.where(ok,gain,-1)
                    k=int(gain.argmax())
                    if gain[k]>best[0] and k<len(qs[j]):best=(gain[k],(j,k))
                if best[1] is None:continue
                j,k=best[1];tr[nd]=(j,float(qs[j][k]));tr.setdefault('_live',{0}).update((2*nd+1,2*nd+2))
                node[m]=np.where(B[m,j]<=k,2*nd+1,2*nd+2)
        leaves={}
        for nd in np.unique(node):
            m=node==nd;v=lr*g[m].sum()/(h[m].sum()+lam);leaves[int(nd)]=float(v);F[m]+=v
        tr.pop('_live',None);trees.append((tr,leaves))
    return trees
def pred(trees,X):
    F=np.zeros(len(X))
    for tr,lv in trees:
        node=np.zeros(len(X),int)
        for nd in sorted(tr):
            m=node==nd;j,th=tr[nd];node[m]=np.where(X[m,j]<=th,2*nd+1,2*nd+2)
        F+=np.array([lv.get(int(i),0) for i in range(15)])[node]
    return F
def judge(t,sc,lo=.6):
    a=round(lo*t['w']);s=sc.copy();s[:a]=-9;s[t['n']-a:]=-9;b=int(s.argmax());near=t['lab'][max(0,b-3):b+4]
    return s[b],(1 if 1 in near else 0 if t['lab'][b]==0 else -1)
if __name__=='__main__':
    R=[]
    for f in range(6):
        m=fit(X[G%6!=f],Y[G%6!=f])
        for t in T:
            if t['c']%6==f:
                v,r=judge(t,pred(m,t['f']));R.append((v,r,t['n']/t['w'],1 in t['lab'],t['id']))
    R.sort(reverse=True)
    for q in(.2,.4,.5,.6,.7,.8,1):
        a=R[:int(q*len(R))];print(q,'ambang %.2f'%a[-1][0],'benar',sum(r[1]==1 for r in a),'celah',sum(r[1]<0 for r in a),'salah',sum(r[1]==0 for r in a))
    json.dump([[float(r[0]),int(r[1]),float(r[2]),bool(r[3]),r[4]] for r in R],open('seam-cv.json','w'))
    m=fit(X,Y);json.dump(m,open('seam-gbm.json','w'))
