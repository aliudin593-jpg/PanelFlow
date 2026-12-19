import json,subprocess,numpy as np,sys
def seam(trees):
    o=[]
    for tr,lv in trees:
        J=[-1]*7;T=[0]*7;V=[0.0]*15
        for k,(j,t) in tr.items():J[int(k)]=j;T[int(k)]=round(t,4)
        for k,v in lv.items():V[int(k)]=round(v,4)
        o.append({'j':J,'t':T,'v':V})
    return o
if __name__=='__main__':
    recs={}
    for l in open('D:/Project/PanelFlow/.belajar-potong/cuts.jsonl',encoding='utf8'):
        if l.strip():
            r=json.loads(l);recs[r['pageHash']]=r
    W,H=36,24
    def th(r):
        b=subprocess.run(['ffmpeg','-v','error','-i','D:/Project/PanelFlow/.belajar-potong/'+r['pageFile'],'-vf',f'scale={W}:{H}:flags=area,format=gray','-f','rawvideo','-'],capture_output=True).stdout
        return np.frombuffer(b,np.uint8).astype(float)
    card=[r for r in recs.values() if (r['pageWidth'],r['pageHeight'])==(1532,1024)]
    end=[r for r in recs.values() if (r['pageWidth'],r['pageHeight'])==(940,626)]
    print('kartu',len(card),'penutup',len(end))
    ads=[{'from':15,'t':[int(v) for v in np.mean([th(r) for r in card],0)]}]+[{'from':0,'t':[int(v) for v in th(r)]} for r in end]
    g=json.load(open('guard-quad.json'));sm=seam(json.load(open('seam-gbm.json')))
    open('../../src/services/cutModels.ts','w',encoding='utf8').write(
     '// Fitted on Dicky\'s own saved cuts (see "Standing rules" in cutLearning.ts). Generated: do not edit by hand.\n'
     f'export const AD_W = {W}, AD_H = {H};\n/** site cards that are never a panel; "from" = first column compared (the cover on the left differs per title) */\nexport const ADS: {{ from: number; t: number[] }}[] = '+json.dumps(ads,separators=(',',':'))+';\n'
     'export const GUARD: { w: number[]; mu: number[]; sd: number[] } = '+json.dumps(g,separators=(',',':'))+';\n'
     'export const SEAM: { j: number[]; t: number[]; v: number[] }[] = '+json.dumps(sm,separators=(',',':'))+';\n'+open('mark.ts.txt').read())
