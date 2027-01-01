# Shrinks oversized logos in place: at most 128 px on the long side (they show at 56 px or less), same file name and format.
# Run it from web/ after `pnpm logos`: python3 scripts/shrink-logos.py (needs Pillow). Files under 12 KB, SVGs, and
# files that would barely shrink are left alone.
import io,os,struct
from PIL import Image
d='public/logos'; T=128; saved=0
def png(im):
    b=io.BytesIO(); im.save(b,'PNG',optimize=True)
    q=io.BytesIO(); im.quantize(256,method=Image.Quantize.FASTOCTREE,dither=0).save(q,'PNG',optimize=True)
    return q.getvalue() if q.tell()<b.tell()*0.7 else b.getvalue()
for f in sorted(os.listdir(d)):
    p=f'{d}/{f}'; n=os.path.getsize(p)
    if n<12_000 or f.endswith('.svg'): continue
    im=Image.open(p); fmt=im.format; w=im.size
    if fmt=='ICO': im.size=max(im.ico.sizes()); im.load(); w=im.size
    elif getattr(im,'n_frames',1)>1: print('skip animated',f); continue
    im=im.convert('RGB' if fmt=='JPEG' else 'RGBA')
    if max(im.size)>T: im.thumbnail((T,T),Image.LANCZOS)
    if fmt=='PNG': out=png(im)
    elif fmt=='ICO':
        b=io.BytesIO(); im.save(b,'PNG',optimize=True); x=b.getvalue(); out=struct.pack('<HHHBBBBHHII',0,1,1,im.width%256,im.height%256,0,0,1,32,len(x),22)+x
    else:
        b=io.BytesIO(); im.save(b,fmt,quality=88); out=b.getvalue()
    if len(out)<n*0.8:
        open(p,'wb').write(out); saved+=n-len(out); print(f'{n:7} -> {len(out):6} {fmt} {w} -> {im.size}  {f}')
print('saved KB',saved//1000)
