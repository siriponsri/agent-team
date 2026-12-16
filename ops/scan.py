"""Reject model artifacts or unexpected binaries in a sealed source extraction."""
import sys,json,re,base64,struct,zlib
from package import payload,digest
from tree import entries,canonical
def journey_png(key,data,index):
    # Q07 stores the browser PNG inline in a content-addressed JSON receipt.
    sha=digest(data)
    if key != 'evidence/coding/'+sha+'.json' or sha not in index['images'] or len(data)>2500000:
        raise ValueError(key)
    obj=json.loads(data)
    if (set(obj)!={'name','profileHash','session','png'} or
        json.dumps(obj,separators=(',',':')).encode()!=data or
        obj['name'] not in ('Q07-before','Q07-after') or
        obj['profileHash']!=index['profileHash'] or obj['session']!=index['session'] or
        not re.fullmatch('[0-9a-f]{64}',obj['profileHash']) or
        not re.fullmatch('[0-9a-f-]{36}',obj['session'])):
        raise ValueError(key)
    raw=base64.b64decode(obj['png'],validate=True)
    if raw[:8]!=bytes.fromhex('89504e470d0a1a0a'):
        raise ValueError(key)
    off=8
    pixels=bytearray()
    while off+12<=len(raw):
        length,kind=struct.unpack_from('>I4s',raw,off)
        end=off+8+length
        if end+4>len(raw) or zlib.crc32(raw[off+4:end])!=int.from_bytes(raw[end:end+4],'big'):
            raise ValueError(key)
        chunk=raw[off+8:end]
        if off==8:
            if kind!=b'IHDR' or chunk!=struct.pack('>IIBBBBB',390,844,8,2,0,0,0):
                raise ValueError(key)
        elif kind==b'IDAT':
            pixels.extend(chunk)
        elif kind==b'IEND' and not length and end+4==len(raw):
            decoder=zlib.decompressobj()
            size=844*(390*3+1)
            rows=decoder.decompress(pixels,size+1)
            if (len(rows)!=size or not decoder.eof or decoder.unused_data or
                decoder.unconsumed_tail or any(f>4 for f in rows[::1171])):
                raise ValueError(key)
            return
        else:
            raise ValueError(key)
        off=end+4
    raise ValueError(key)

def scan(files):
 for k,v in files.items():
  if re.search(r'\.(?:gguf|safetensors|onnx|part|pt|pth|bin|ckpt|tflite|weights)$',k,re.I) or v.startswith((b'GGUF',b'PK\x03\x04',b'version https://git-lfs.github.com/spec/v1')):raise ValueError(k)
  if k.startswith('evidence/screens/') and k.endswith('.png') and v.startswith(b'\x89PNG') and v.endswith(b'IEND\xaeB\x60\x82'):continue
  if k.startswith('evidence/coding/') and k.endswith('.json') and b'"png":' in v and 'evidence/coding/journey.log' in files:
   journey_png(k,v,json.loads(files['evidence/coding/journey.log']))
   continue
  s=v.decode()
  if '\x00' in s or re.search(r'[A-Za-z0-9+/]{100000,}',s):raise ValueError(k)
 print(json.dumps(dict(result='PASS',checked=len(files),suspected_weight_files=0,scope='release payload paths and binary/encoding signatures; no claim of arbitrary steganography detection',tree=digest(canonical(entries())))))
if __name__=='__main__':scan(dict(payload()))
