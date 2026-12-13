"""Publish configured models and account-specific examples; no model/test calls."""
from pathlib import Path
import json
import re
import subprocess
import tarfile
import time

root = Path('/opt/game-support-deploy/game-support-agent')
stamp = str(int(time.time()))
services = ('agent-api', 'mcp-server', 'player-chat')
model_settings = {'REASONING_MODEL_NAME':'qwen3.8-max','GENERATE_MODEL_NAME':'qwen3.8-max-0902'}

def snapshot(service):
    code = "import json; from app.core.config import get_settings; s=get_settings(); print(json.dumps({k:getattr(s,k) for k in ('REASONING_MODEL_NAME','GENERATE_MODEL_NAME','ENABLE_THINKING')}))"
    result = subprocess.check_output(['docker','exec','game-support-server-'+service+'-1','python','-c',code], text=True)
    print(service, result.strip(), flush=True)

print('Previous configuration:', flush=True)
snapshot('agent-api')
snapshot('mcp-server')
rag_code = "import json; from app.core.config import settings; print(json.dumps({k:getattr(settings,k) for k in ('EMBED_PROVIDER','RERANK_PROVIDER','CLOUD_EMBED_MODEL','CLOUD_RERANK_MODEL')}))"
print('Retrieval models:',subprocess.check_output(['docker','exec','game-support-server-rag-api-1','python','-c',rag_code],text=True).strip(),flush=True)

env = root / '.env'
original_env = env.read_text()
backup_env = root.parent / ('before-model-examples-'+stamp+'.env')
backup_env.write_text(original_env)
backup_env.chmod(0o600)
updated = original_env
for key,value in model_settings.items():
    updated,count = re.subn(r'^'+key+r'=.*$',key+'='+value,updated,flags=re.MULTILINE)
    assert count <= 1, 'Duplicate configuration: '+key
    if not count:
        updated = updated.rstrip()+'\n'+key+'='+value+'\n'

with tarfile.open('/opt/game-support-deploy/model-examples-release.tar.gz') as bundle:
    members = bundle.getmembers()
    for member in members:
        assert (root/member.name).resolve().is_relative_to(root) and member.isfile(),member.name
    with tarfile.open(root.parent / ('before-model-examples-'+stamp+'.tar.gz'),'w:gz') as backup:
        for member in members:
            if (root/member.name).exists():
                backup.add(root/member.name,arcname=member.name)
    bundle.extractall(root,filter='data')
env.write_text(updated)
for service in services:
    image = subprocess.check_output(['docker','inspect','-f','{{.Image}}','game-support-server-'+service+'-1'],text=True).strip()
    subprocess.run(['docker','tag',image,'game-support-model-rollback-'+service+':'+stamp],check=True)
subprocess.run(['docker','compose','build',*services],cwd=root,check=True)
subprocess.run(['docker','compose','up','-d','--no-deps','--wait',*services],cwd=root,check=True)
subprocess.run(['docker','cp',str(root/'deploy/vultr/move-open-demo-tickets-to-october.py'),
                'game-support-server-agent-api-1:/tmp/move-open-demo-tickets-to-october.py'],check=True)
subprocess.run(['docker','exec','-e','PYTHONPATH=/app','game-support-server-agent-api-1',
                'python','/tmp/move-open-demo-tickets-to-october.py'],check=True)
print('Active configuration:',flush=True)
snapshot('agent-api')
snapshot('mcp-server')
print('Model/example release complete; backup:',stamp,flush=True)
