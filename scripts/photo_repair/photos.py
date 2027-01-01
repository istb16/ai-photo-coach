"""Downloads CC BY 2.0 training photos of Open Images, shrunk to 320 px on the short side.
usage: python photos.py FOLDER COUNT      (safe to stop and start again)"""
from awake import stay_awake
import csv,os,random,sys,time,urllib.request
from concurrent.futures import ThreadPoolExecutor
import cv2,numpy as np
stay_awake();D,N=sys.argv[1],int(sys.argv[2]);os.makedirs(D+'/photos',exist_ok=True);L=D+'/images.csv';cv2.setNumThreads(1)
if not os.path.exists(L):
    print('list, about 640 MB',flush=True);urllib.request.urlretrieve('https://storage.googleapis.com/openimages/2018_04/train/train-images-boxable-with-rotation.csv',L+'.part');os.replace(L+'.part',L)
ids=[r[0] for r in csv.reader(open(L,encoding='utf-8')) if r[4].rstrip('/').endswith('licenses/by/2.0') and r[11] in('0.0','0')];ids.sort();random.Random(7).shuffle(ids);t=time.time()
def f(i):
    p=f'{D}/photos/{i}.jpg'
    if os.path.exists(p):return 1
    for _ in range(3):
        try:b=urllib.request.urlopen(f'https://open-images-dataset.s3.amazonaws.com/train/{i}.jpg',timeout=20).read();break
        except Exception:b=None
    im=None if not b else cv2.imdecode(np.frombuffer(b,'u1'),cv2.IMREAD_REDUCED_COLOR_2)
    if im is None or min(im.shape[:2])<320:return 0
    k=320/min(im.shape[:2]);im=cv2.resize(im,None,fx=k,fy=k,interpolation=cv2.INTER_AREA);ok,j=cv2.imencode('.jpg',im,[1,92])
    with open(p+'.part','wb') as o:o.write(j.tobytes())
    os.replace(p+'.part',p);return 1
n=0
with ThreadPoolExecutor(48) as e:
    for j,x in enumerate(e.map(f,ids[:N])):
        n+=x
        if j%5000==4999:print(j+1,'tried',n,'kept',int(time.time()-t),'s',flush=True)
print('done',n)
