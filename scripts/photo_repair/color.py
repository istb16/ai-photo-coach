"""Trains the larger colouring net from random weights on CC BY 2.0 photos.
usage: python color.py FOLDER HOURS [batch] [size]      (FOLDER/photos from photos.py; continues from FOLDER/color.pt)
Object names (FOLDER/labels.csv, Open Images boxable image labels, CC BY 4.0) are a second task that teaches what things are."""
from awake import stay_awake
import copy,csv,glob,os,random,sys,time,urllib.request
import cv2,numpy as np,torch,torch.nn as nn,torch.nn.functional as F
from torch.utils.data import Dataset,DataLoader
g=np.arange(-90,100,10);BIN=np.array([(a,b) for a in g for b in g],'f4')
C=lambda i,o,t=1:nn.Sequential(nn.Conv2d(i,o,3,t,1,bias=False),nn.BatchNorm2d(o),nn.ReLU())
class R(nn.Module):
    def __init__(z,w):super().__init__();z.f=nn.Sequential(C(w,w),nn.Conv2d(w,w,3,1,1,bias=False),nn.BatchNorm2d(w));nn.init.zeros_(z.f[2].weight)
    def forward(z,x):return F.relu(x+z.f(x))
class Net(nn.Module): # gray in, colour probabilities at a quarter of the size out
    def __init__(s,k,names,c=(32,64,128,224,320),d=(2,3,4,3)):
        super().__init__();B=lambda i,o,n:nn.Sequential(C(i,o,2),*[R(o) for _ in range(n)]);s.a=nn.Sequential(C(1,c[0],2),B(c[0],c[1],d[0]));s.b=B(c[1],c[2],d[1]);s.c=B(c[2],c[3],d[2]);s.d=B(c[3],c[4],d[3])
        s.g=nn.Linear(c[4],c[4]);s.n=nn.Linear(c[4],names);s.u=nn.Sequential(C(c[4]+c[3],c[3]),R(c[3]));s.v=nn.Sequential(C(c[3]+c[2],c[2]),R(c[2]));s.w=nn.Sequential(C(c[2]+c[1],c[2]),R(c[2]));s.o=nn.Conv2d(c[2],k,1)
    def forward(s,x):
        U=lambda x:F.interpolate(x,scale_factor=2,mode='bilinear',align_corners=False);a=s.a(x);b=s.b(a);c=s.c(b);d=s.d(c);q=d.mean((2,3));d=d+F.relu(s.g(q))[:,:,None,None]
        return s.o(s.w(torch.cat((U(s.v(torch.cat((U(s.u(torch.cat((U(d),c),1))),b),1))),a),1))),s.n(q)
def corners(ab):
    p=(ab.clamp(-90,90)+90)/10;i=p.floor().clamp(max=17);f=p-i;i=i.long();return [((i[:,0]+a)*19+i[:,1]+b,(f[:,0] if a else 1-f[:,0])*(f[:,1] if b else 1-f[:,1])) for a in(0,1) for b in(0,1)]
class Photos(Dataset):
    def __init__(s,P,Y,n,names,train):s.P=P;s.Y=Y;s.n=n;s.k=names;s.t=train
    def __len__(s):return len(s.P)
    def __getitem__(s,i):
        n=s.n;im=cv2.imread(s.P[i])
        if im is None:return s[(i+1)%len(s.P)]
        h,w=im.shape[:2]
        if s.t:q=random.uniform(.6,1);a,b=int(h*q),int(w*q);y,x=random.randint(0,h-a),random.randint(0,w-b);im=im[y:y+a,x:x+b]
        im=cv2.resize(im,(n,n),interpolation=cv2.INTER_AREA)
        if s.t and random.random()<.5:im=im[:,::-1].copy()
        ab=cv2.resize(cv2.cvtColor(im.astype('f4')/255,cv2.COLOR_BGR2Lab)[...,1:],(n//4,n//4),interpolation=cv2.INTER_AREA);m=ab.mean((0,1));ok=np.hypot(*(ab-m).reshape(-1,2).T).mean()>=3 and np.hypot(*m)<=24
        y=np.zeros(s.k,'f4')
        for q in s.Y.get(os.path.basename(s.P[i])[:-4],()):y[q//2]=1 if q&1 else -1
        return torch.from_numpy(cv2.cvtColor(im,6)[None]),torch.from_numpy(ab.transpose(2,0,1).copy()),torch.from_numpy(y),torch.tensor(float(ok))
def main():
    stay_awake()
    D,H=sys.argv[1],float(sys.argv[2]);B=int(sys.argv[3]) if len(sys.argv)>3 else 64;n=int(sys.argv[4]) if len(sys.argv)>4 else 192;cv2.setNumThreads(1);dev='cuda' if torch.cuda.is_available() else 'cpu'
    for f,u in(('classes.csv','class-descriptions-boxable.csv'),('labels.csv','train-annotations-human-imagelabels-boxable.csv')):
        if not os.path.exists(f'{D}/{f}'):urllib.request.urlretrieve('https://storage.googleapis.com/openimages/v5/'+u,f'{D}/{f}.part');os.replace(f'{D}/{f}.part',f'{D}/{f}')
    P=sorted(glob.glob(D+'/photos/*.jpg'));have={os.path.basename(p)[:-4] for p in P};K={r[0]:i for i,r in enumerate(csv.reader(open(D+'/classes.csv',encoding='utf-8')))};Y={}
    for l in open(D+'/labels.csv',encoding='utf-8'):
        i,_,c,v=l.rstrip().split(',')
        if i in have and c in K:Y.setdefault(i,[]).append(K[c]*2+(v=='1'))
    V=min(1024,len(P)//5);held,P=P[:V],P[V:];W=min(8,max(0,(os.cpu_count() or 2)-2)) if dev=='cuda' else 0
    dl=DataLoader(Photos(P,Y,n,len(K),True),B,True,num_workers=W,drop_last=True,persistent_workers=W>0,pin_memory=dev=='cuda');hl=DataLoader(Photos(held,Y,n,len(K),False),32);f=D+'/color.pt'
    if os.path.exists(f):s=torch.load(f,map_location='cpu',weights_only=False);hist=s['hist']
    else:
        s=None;hist=np.zeros(361)
        for i in range(0,len(P),max(1,len(P)//6000)):
            for j,w in corners(torch.from_numpy(cv2.resize(cv2.cvtColor(cv2.imread(P[i]).astype('f4')/255,cv2.COLOR_BGR2Lab)[...,1:],(n//4,n//4),interpolation=cv2.INTER_AREA).transpose(2,0,1)[None].copy())):hist+=np.bincount(j.flatten().numpy(),w.flatten().double().numpy(),minlength=361)
    keep=np.nonzero(hist>hist.sum()*4e-6)[0];m=torch.full((361,),-1);m[torch.from_numpy(keep)]=torch.arange(len(keep));m=m.to(dev);q=hist[keep]/hist[keep].sum();w=1/(.85*q+.15/len(q));w/=(q*w).sum();w=torch.from_numpy(w).float().to(dev)
    G=Net(len(keep),len(K)).to(dev).to(memory_format=torch.channels_last);E=copy.deepcopy(G).eval();opt=torch.optim.AdamW(G.parameters(),1e-3,weight_decay=.02);k=0;base=0.
    if s:G.load_state_dict(s['G']);E.load_state_dict(s['E']);opt.load_state_dict(s['opt']);k=s['k'];base=s['hours'];print('continue from',k)
    dt=torch.bfloat16 if dev=='cpu' or torch.cuda.is_bf16_supported() else torch.float16;sc=torch.amp.GradScaler(dev,enabled=dt==torch.float16);print(dev,len(P),'photos',len(Y),'with names',sum(p.numel() for p in G.parameters()),'params',flush=True)
    def closs(o,ab,ok):
        l=F.log_softmax(o.float(),1);t=z=0
        for j,c in corners(ab):v=m[j];a=(v>=0)*ok[:,None,None];v=v.clamp(min=0);c=c*w[v]*a;t=t-(c*l.gather(1,v[:,None])[:,0]).sum();z=z+c.sum()
        return t/z.clamp(min=1)
    def check():
        r=[]
        with torch.no_grad(),torch.autocast(dev,dt):
            for x,ab,_,ok in hl:r.append(closs(E(x.to(dev).float()/127.5-1)[0],ab.to(dev),ok.to(dev)).item())
        return round(float(np.mean(r)),4)
    def save():torch.save(dict(G=G.state_dict(),E=E.state_dict(),opt=opt.state_dict(),k=k,hours=base+(time.time()-T)/3600,hist=hist,keep=keep),f+'.part');os.replace(f+'.part',f)
    T=time.time();s=[0,0]
    while time.time()-T<H*3600:
        for x,ab,y,ok in dl:
            t=(time.time()-T)/3600/H
            if t>=1:break
            for p in opt.param_groups:p['lr']=1e-3*min(1,(k+1)/1000)*max(.01,.5+.5*np.cos(np.pi*t))
            x=x.to(dev,non_blocking=True).float()/255;ab=ab.to(dev,non_blocking=True);y=y.to(dev,non_blocking=True);ok=ok.to(dev);r=lambda a,b:a+b*torch.rand(len(x),1,1,1,device=dev);x=x**r(.7,.7);lo=r(0,.2);x=lo+(r(.75,.25)-lo)*x+torch.randn_like(x)*r(0,.05)
            if random.random()<.3:q=random.uniform(.4,.8);x=F.interpolate(F.interpolate(x,scale_factor=q,mode='bilinear'),size=(n,n),mode='bilinear') # soft old lenses
            with torch.autocast(dev,dt):o,c=G((x*2-1).contiguous(memory_format=torch.channels_last))
            kn=(y!=0).float();c=(F.binary_cross_entropy_with_logits(c.float(),(y>0).float(),reduction='none')*kn).sum()/kn.sum().clamp(min=1);l=closs(o,ab,ok);opt.zero_grad();sc.scale(l+c).backward();sc.unscale_(opt);nn.utils.clip_grad_norm_(G.parameters(),5);sc.step(opt);sc.update();k+=1
            with torch.no_grad():
                d=min(.9995,k/(k+50))
                for a,b in zip(E.state_dict().values(),G.state_dict().values()):a.lerp_(b,1-d) if a.is_floating_point() else a.copy_(b)
            if k%20==0:s[0]+=l.item();s[1]+=c.item()
            if k%1000==0:print(k,int(time.time()-T),'s colour',round(s[0]/50,3),'names',round(s[1]/50,3),flush=True);s=[0,0]
            if k%5000==0:save();print('held-out',check(),flush=True)
    save();print('end',k,'held-out',check())
if __name__=='__main__':main()
