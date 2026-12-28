"""JetAnvil metadata collector. No installation or execution of vendor commands."""
import argparse, gzip, hashlib, json, re, subprocess
from datetime import datetime, timezone
from pathlib import Path
from lxml import html

def clean(node):
    return ' '.join(node.text_content().split())

def collect(suite, cache, manifests):
    urls = dict(archive='https://developer.nvidia.com/embedded/jetpack-archive',
        torch='https://docs.nvidia.com/deeplearning/frameworks/install-pytorch-jetson-platform-release-notes/pytorch-jetson-rel.html',
        apt=f'https://repo.download.nvidia.com/jetson/common/dists/{suite}/main/binary-arm64/Packages.gz')
    sources = {}
    def fetch(key):
        url = urls[key]
        raw = (cache/key).read_bytes() if cache else subprocess.check_output(
            ['curl','-fsSL','--proto','=https','--max-time','90','--retry','2',url])
        sources[key] = dict(url=url,sha256=hashlib.sha256(raw).hexdigest())
        return raw
    devices, builds, packages, extras = [], [], [], []
    archive = html.fromstring(fetch('archive').decode())
    for a in archive.xpath('//li/a[starts-with(normalize-space(.),"JetPack ")]'):
        for li in a.xpath('../ul/li'):
            m = re.search(r'L4T\s+([0-9.]+)',clean(li))
            if m and 'Orin Nano' in clean(li):
                devices.append(dict(jetpack=clean(a)[8:],l4t=m[1],hardware=clean(li).split('[')[0].strip()))
    doc = html.fromstring(fetch('torch').decode())
    remaining=0
    for row in doc.xpath('//table[.//th[contains(.,"PyTorch")] and .//th[contains(.,"JetPack")]]/tbody/tr'):
        cells = row.xpath('./td')
        if remaining:
            cells.append(previous)
            remaining-=1
        elif len(cells)==4:
            previous=cells[-1]
            remaining=int(previous.get("rowspan","1"))-1
        if len(cells)!=4 or any(c.get('rowspan','1')!='1' for c in cells[:3]):
            raise ValueError('Review changed PyTorch table layout')
        builds.append(dict(zip(['torch','container','wheel','jetpack'],[clean(c) or None for c in cells])))
    for block in gzip.decompress(fetch('apt')).decode().split('\n\n'):
        fields = dict(re.findall(r'^([A-Za-z0-9-]+): (.*)$',block,re.M))
        if fields.get('Package','').startswith(('nvidia-jetpack','cuda-toolkit','libcudnn','libnvinfer','tensorrt','nvidia-tensorrt','nvidia-cuda')):
            packages.append({k:fields[k] for k in ['Package','Version','Architecture','Depends','Conflicts','Filename','SHA256'] if k in fields})
    if not all((devices, builds, packages)):
        raise ValueError('Missing source rows, refusing to replace snapshot')
    for path in manifests:
        data=json.loads(path.read_bytes())
        sw=data.get('sw')
        if not isinstance(sw,dict) or not sw:
            raise ValueError('Expected a nonempty sw object in '+path.name)
        components=[]
        for key,obj in sw.items():
            if not isinstance(obj,dict):
                raise ValueError('Unexpected component '+key)
            hw=obj.get('platforms',{}).get('supportedHardware',{})
            components.append(dict(id=key,series=hw.get('seriesIds'),devices=hw.get('deviceIds')))
        extras.append(dict(file=path.name,schema=data.get('information',{}).get('schemaVersion'),components=components))
    return dict(schema=1,generated=datetime.now(timezone.utc).isoformat(),sources=sources,
                orin_nano=devices,pytorch_all=builds,apt_suite=suite,common_arm64=packages,local_sw=extras)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--suite',default='r36.4',type=lambda s: s if re.fullmatch(r'r\d+\.\d+',s) else p.error('Invalid suite'))
    p.add_argument('--cache',type=Path)
    p.add_argument('--manifest',action='append',type=Path,default=[])
    p.add_argument('--out',type=Path,default=Path('registry.json'))
    args=p.parse_args()
    result=collect(args.suite,args.cache,args.manifest)
    tmp=args.out.with_suffix('.tmp')
    tmp.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    tmp.replace(args.out)
    print({k:len(result[k]) for k in ('orin_nano','pytorch_all','common_arm64','local_sw')})
