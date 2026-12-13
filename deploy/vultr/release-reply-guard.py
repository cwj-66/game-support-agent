from pathlib import Path
import shutil,subprocess,time
root=Path('/opt/game-support-deploy/game-support-agent')
source=root.parent/'generate.py';target=root/'agent/nodes/generate.py'
compile(source.read_text(encoding='utf-8-sig'),str(target),'exec')
backup=target.with_name('generate.before-button-guard-'+str(int(time.time()))+'.py')
shutil.copy2(target,backup)
image=subprocess.check_output(['docker','inspect','-f','{{.Image}}','game-support-server-agent-api-1'],text=True).strip()
tag=subprocess.check_output(['docker','inspect','-f','{{.Config.Image}}','game-support-server-agent-api-1'],text=True).strip()
try:
 shutil.copyfile(source,target)
 subprocess.run(['docker','compose','build','agent-api'],cwd=root,check=True)
 subprocess.run(['docker','compose','up','-d','--no-deps','--wait','agent-api'],cwd=root,check=True)
except Exception:
 shutil.copy2(backup,target);subprocess.run(['docker','tag',image,tag],check=True)
 subprocess.run(['docker','compose','up','-d','--no-deps','agent-api'],cwd=root,check=True)
 raise
print('Reply action guard deployed; no model calls performed.')
