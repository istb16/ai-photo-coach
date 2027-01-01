"""Trains an inpainting net from random weights. No pretrained parts and no perceptual loss, because those come from ImageNet.
usage: python eraser.py FOLDER HOURS [batch] [size] [width] [blocks]      (continues from FOLDER/eraser.pt if it exists)"""
from awake import stay_awake
import glob,os,sys,time,copy,random
import cv2,numpy as np,torch,torch.nn as nn,torch.nn.functional as F
from torch.utils.data import Dataset,DataLoader
class Spectral(nn.Module):
    """Looks at the whole picture at once through its waves (Fourier convolution)."""
    def __init__(s,c):super().__init__();h=c//2;s.a=nn.Sequential(nn.Conv2d(c,h,1,bias=False),nn.BatchNorm2d(h),nn.ReLU());s.f=nn.Sequential(nn.Conv2d(2*h,2*h,1,bias=False),nn.BatchNorm2d(2*h),nn.ReLU());s.b=nn.Conv2d(h,c,1,bias=False)
    def forward(s,x):
        x=s.a(x);h,w=x.shape[-2:]
        with torch.autocast(x.device.type,enabled=False):z=torch.fft.rfft2(x.float(),norm='ortho');z=torch.cat((z.real,z.imag),1)
        z=s.f(z)
        with torch.autocast(x.device.type,enabled=False):r,i=z.float().chunk(2,1);y=torch.fft.irfft2(torch.complex(r,i),s=(h,w),norm='ortho')
        return s.b(x+y)
class FFC(nn.Module): # 1/4 local channels, 3/4 global channels
    def __init__(s,c):
        super().__init__();s.l=c//4;g=c-s.l;C=lambda i,o:nn.Conv2d(i,o,3,padding=1,padding_mode='reflect',bias=False);s.ll=C(s.l,s.l);s.lg=C(s.l,g);s.gl=C(g,s.l);s.gg=Spectral(g);s.nl=nn.BatchNorm2d(s.l);s.ng=nn.BatchNorm2d(g)
    def forward(s,x):l,g=x[:,:s.l],x[:,s.l:];return torch.cat((F.relu(s.nl(s.ll(l)+s.gl(g))),F.relu(s.ng(s.lg(l)+s.gg(g)))),1)
class Net(nn.Module):
    def __init__(s,c=48,blocks=9):
        super().__init__();D=lambda i,o:nn.Sequential(nn.Conv2d(i,o,3,2,1,bias=False),nn.BatchNorm2d(o),nn.ReLU());U=lambda i,o:nn.Sequential(nn.Upsample(scale_factor=2,mode='bilinear',align_corners=False),nn.Conv2d(i,o,3,padding=1,bias=False),nn.BatchNorm2d(o),nn.ReLU())
        s.i=nn.Sequential(nn.Conv2d(4,c,7,padding=3,padding_mode='reflect',bias=False),nn.BatchNorm2d(c),nn.ReLU(),D(c,2*c),D(2*c,4*c),D(4*c,8*c));s.m=nn.ModuleList(nn.Sequential(FFC(8*c),FFC(8*c)) for _ in range(blocks));s.o=nn.Sequential(U(8*c,4*c),U(4*c,2*c),U(2*c,c),nn.Conv2d(c,3,7,padding=3,padding_mode='reflect'))
    def forward(s,x,m):
        y=s.i(torch.cat((x*(1-m),m),1))
        for b in s.m:y=y+b(y)
        return x*(1-m)+torch.sigmoid(s.o(y).float())*m
class Judge(nn.Module):
    def __init__(s,c=64):
        super().__init__();w=[3,c,2*c,4*c,8*c];S=nn.utils.parametrizations.spectral_norm;s.f=nn.ModuleList(nn.Sequential(S(nn.Conv2d(a,b,4,2 if i<3 else 1,1)),nn.LeakyReLU(.2)) for i,(a,b) in enumerate(zip(w[:-1],w[1:])));s.o=S(nn.Conv2d(w[-1],1,4,padding=1))
    def forward(s,x):
        r=[]
        for f in s.f:x=f(x);r.append(x)
        return s.o(x),r
def mask(n,R):
    m=np.zeros((n,n),'u1')
    if R.random()<.55: # brush strokes
        for _ in range(R.randint(1,5)):
            p=[R.randrange(n),R.randrange(n)];a=R.uniform(0,6.3)
            for _ in range(R.randint(2,9)):a+=R.uniform(-1.2,1.2);l=R.uniform(.05,.3)*n;q=[int(p[0]+l*np.cos(a)),int(p[1]+l*np.sin(a))];w=int(R.uniform(.03,.17)*n);cv2.line(m,tuple(p),tuple(q),1,w);cv2.circle(m,tuple(q),w//2,1,-1);p=q
    else: # blobs shaped like people and things
        for _ in range(R.randint(1,3)):
            c=np.array([R.uniform(.15,.85)*n,R.uniform(.15,.85)*n]);r=R.uniform(.07,.27)*n;t=np.linspace(0,2*np.pi,14)[:-1];k=np.array([R.uniform(.5,1.2) for _ in t])[:,None];cv2.fillPoly(m,[(c+np.c_[np.cos(t)*R.uniform(.4,1),np.sin(t)]*r*k).astype('i4')],1)
    return m if .02<m.mean()<.5 else mask(n,R)
class Photos(Dataset):
    def __init__(s,P,n):s.P=P;s.n=n
    def __len__(s):return len(s.P)
    def __getitem__(s,i):
        R=random.Random() if len(s.P)>64 else random.Random(i);im=cv2.imread(s.P[i])
        if im is None:return s[(i+1)%len(s.P)]
        n=s.n;h,w=im.shape[:2];k=R.uniform(n,min(h,w))/n if min(h,w)>n else min(h,w)/n;z=int(n*k);a,b=R.randint(0,h-z),R.randint(0,w-z);im=cv2.resize(im[a:a+z,b:b+z],(n,n),interpolation=cv2.INTER_AREA)[:,:,::-1]
        if R.random()<.5:im=im[:,::-1]
        return torch.from_numpy(im.copy()).permute(2,0,1),torch.from_numpy(mask(n,R)[None]).float()
def main():
    stay_awake()
    D,H=sys.argv[1],float(sys.argv[2]);width=int(sys.argv[5]) if len(sys.argv)>5 else 48;blocks=int(sys.argv[6]) if len(sys.argv)>6 else 9;B=int(sys.argv[3]) if len(sys.argv)>3 else 16;n=int(sys.argv[4]) if len(sys.argv)>4 else 256;cv2.setNumThreads(1);dev='cuda' if torch.cuda.is_available() else 'cpu';P=sorted(glob.glob(D+'/photos/*.jpg'));held,P=P[:64],P[64:];print(dev,len(P),'photos',flush=True)
    dt=torch.bfloat16 if dev=='cpu' or torch.cuda.is_bf16_supported() else torch.float16;G,J=Net(width,blocks).to(dev),Judge(width).to(dev);E=copy.deepcopy(G).eval();og=torch.optim.AdamW(G.parameters(),2e-4,(.5,.99));oj=torch.optim.AdamW(J.parameters(),1e-4,(.5,.99));k=0;sc=torch.amp.GradScaler(dev,enabled=dt==torch.float16);f=D+'/eraser.pt'
    if os.path.exists(f):s=torch.load(f,map_location=dev);[a.load_state_dict(s[q]) for a,q in((G,'G'),(J,'J'),(E,'E'),(og,'og'),(oj,'oj'))];k=s['k'];print('continue from',k)
    print('params',sum(p.numel() for p in G.parameters()));W=min(8,max(0,(os.cpu_count() or 2)-2)) if dev=='cuda' else 0;dl=DataLoader(Photos(P,n),B,True,num_workers=W,drop_last=True,persistent_workers=W>0,pin_memory=dev=='cuda');hl=DataLoader(Photos(held,n),8);T=last=time.time();s=[0]*4;c=0
    def save():torch.save(dict(G=G.state_dict(),J=J.state_dict(),E=E.state_dict(),og=og.state_dict(),oj=oj.state_dict(),k=k),f+'.part');os.replace(f+'.part',f)
    def check():
        e=z=0;rows=[]
        with torch.no_grad():
            for x,m in hl:
                x=x.to(dev).float()/255;m=m.to(dev);o=E(x,m);e+=((o-x).abs()*m).sum().item();z+=3*m.sum().item()
                if len(rows)<2:rows.append(torch.cat((x*(1-m)+m,o,x),2).permute(2,0,3,1).flatten(1,2))
        cv2.imwrite(f'{D}/sample-{k:07d}.jpg',(torch.cat(rows,0).cpu().numpy()[:,:,::-1]*255).astype('u1'));return round(e/z,4)
    while time.time()-T<H*3600:
        for x,m in dl:
            x=x.to(dev,non_blocking=True).float()/255;m=m.to(dev,non_blocking=True)
            with torch.autocast(dev,dt):
                o=G(x,m);md=F.interpolate(m,size=(n//8-1,n//8-1),mode='area').clamp(0,1)
                r,_=J(x*2-1);q,_=J(o.detach()*2-1);md=F.adaptive_max_pool2d(m,r.shape[-2:]);lj=F.softplus(-r.float()).mean()+(F.softplus(q.float())*md+F.softplus(-q.float())*(1-md)).mean()
            oj.zero_grad();sc.scale(lj).backward();sc.step(oj)
            with torch.autocast(dev,dt):
                q,fq=J(o*2-1)
                with torch.no_grad():_,fr=J(x*2-1)
                fm=sum((a.float()-b.float()).abs().mean() for a,b in zip(fq,fr));area=m.mean((1,2,3),keepdim=True);l1=((o-x).abs()*m/area).mean();adv=(F.softplus(-q.float())*md).sum()/md.sum()
                warm=min(1,k/3000);lg=10*l1+warm*(1*adv+10*fm)
            og.zero_grad();sc.scale(lg).backward();sc.unscale_(og);nn.utils.clip_grad_norm_(G.parameters(),5);sc.step(og);sc.update();k+=1;c+=1
            with torch.no_grad():
                d=min(.999,k/(k+100))
                for a,b in zip(E.state_dict().values(),G.state_dict().values()):a.lerp_(b,1-d) if a.is_floating_point() else a.copy_(b)
            for i,v in enumerate((l1,adv,fm,lj)):s[i]+=v.item() if k%10==0 else 0
            if k%500==0:print(k,int(time.time()-T),'s',[round(v/50,3) for v in s],f'{c/(time.time()-last):.1f} steps/s',flush=True);s=[0]*4;c=0;last=time.time()
            if k%5000==0:save();print('held-out error',check(),flush=True)
            if time.time()-T>H*3600:break
    save();print('end',k,'held-out error',check())
if __name__=='__main__':main()
