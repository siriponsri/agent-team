"""Read-only Linux discovery. Never take resource grants from this output."""
import datetime, json, re, subprocess, sys
commands = [
 'date -Is','hostnamectl','cat /etc/os-release','uname -a','lscpu','numactl --hardware',
 'free -h','grep -E ^(MemTotal|MemAvailable|SwapTotal|SwapFree): /proc/meminfo',
 'cat /proc/pressure/memory','swapon --show','cat /sys/fs/cgroup/memory.current',
 'nvidia-smi','nvidia-smi --query-gpu=index,uuid,name,driver_version,memory.total,memory.used,memory.free,utilization.gpu,pci.bus_id,compute_cap --format=csv',
 'nvidia-smi --query-compute-apps=gpu_uuid,pid,process_name,used_gpu_memory --format=csv',
 'nvidia-smi topo -m','nvidia-smi topo -p2p r','df -hT / /data /scratch','df -i / /data /scratch',
 'lsblk -o NAME,TYPE,SIZE,FSTYPE,MOUNTPOINTS,MODEL','findmnt -T /data -o SOURCE,TARGET,FSTYPE',
 'findmnt -T /scratch -o SOURCE,TARGET,FSTYPE','cat /proc/mdstat','ip -br link',
 'nvcc --version','docker --version','docker compose version','nvidia-container-cli --version',
 'docker ps --format {{.Names}}:{{.Status}}','systemctl list-units --type=service --state=running --no-pager --no-legend --plain',
 'ps -eo pid,user,comm,rss','node --version'
]
def redact(s):
    return re.sub(r'(?i)\S*(?:password|secret|token|api[_-]?key)\S*','[REDACTED]',s or '')[:40000]
failed=[]
for cmd in commands:
    now=datetime.datetime.now(datetime.timezone.utc).isoformat()
    try:
        x=subprocess.run(cmd.split(),capture_output=True,text=True,timeout=15)
        rc,out,err=x.returncode,x.stdout,x.stderr
    except (OSError,subprocess.TimeoutExpired) as exc:
        rc,out,err=None,'',str(exc)
    if rc!=0: failed.append(cmd)
    print(json.dumps(dict(at=now,command=cmd,exit=rc,stdout=redact(out),stderr=redact(err))),flush=True)
print(json.dumps(dict(unavailable=failed,authorization=False,admission=False)))
sys.exit(2 if failed else 0)
