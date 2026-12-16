"""Seal source inputs independently from derived evidence and release envelopes."""
from pathlib import Path
import json,subprocess,sys,zipfile
from package import payload,digest
def canonical(x):
 return json.dumps(x,ensure_ascii=False,separators=(',',':'),sort_keys=True).encode()
def entries():
 files=dict(payload())
 return [dict(path=k,bytes=len(v),sha256=digest(v)) for k,v in sorted(files.items()) if not k.startswith(('evidence/','acceptance/ACCEPTANCE_TRACKER')) and k not in {'SOURCE_MANIFEST.json','MODEL_ACQUISITION_PLAN.json','COMPLETION_LEDGER.json','AUDIT_CLOSURE_REPORT.md','BUILD_REPORT.md','WORK_VALIDATION_REPORT.md','WORK_GATE_REPORT.md','WORK_CHECKPOINT.md','BACKLOG.md','STATUS.md','HANDOFF.md','T3_DEPLOY_QML_PROMPT_TH.md'}]
if __name__=='__main__':
 rows=entries()
 tree=digest(canonical(rows))
 Path('SOURCE_MANIFEST.json').write_text(json.dumps(dict(files=rows),indent=2))
 plan=subprocess.check_output([sys.executable,'-B','gpu/acquire.py','manifest','--source-tree-sha256',tree])
 import jsonschema
 jsonschema.validate(json.loads(plan),json.loads(Path('contracts/MODEL_ACQUISITION_PLAN.schema.json').read_text()))
 Path('MODEL_ACQUISITION_PLAN.json').write_bytes(plan)
 print(tree)
