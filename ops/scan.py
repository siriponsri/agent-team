"""Reject model artifacts or unexpected binaries in a sealed source extraction."""
import sys,json,re
from package import payload,digest
from tree import entries,canonical
def scan(files):
 for k,v in files.items():
  if re.search(r'\.(?:gguf|safetensors|onnx|part|pt|pth|bin|ckpt|tflite|weights)$',k,re.I) or v.startswith((b'GGUF',b'PK\x03\x04',b'version https://git-lfs.github.com/spec/v1')):raise ValueError(k)
  if k.startswith('evidence/screens/') and k.endswith('.png') and v.startswith(b'\x89PNG') and v.endswith(b'IEND\xaeB\x60\x82'):continue
  s=v.decode()
  if '\x00' in s or re.search(r'[A-Za-z0-9+/]{100000,}',s):raise ValueError(k)
 print(json.dumps(dict(result='PASS',checked=len(files),suspected_weight_files=0,scope='release payload paths and binary/encoding signatures; no claim of arbitrary steganography detection',tree=digest(canonical(entries())))))
if __name__=='__main__':scan(dict(payload()))
