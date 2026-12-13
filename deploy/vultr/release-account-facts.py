"""Publish targeted account facts and connection recovery, with rollback."""
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import time

root=Path('/opt/game-support-deploy/game-support-agent')
stamp=str(int(time.time()))
stage=root.parent/('account-facts-stage-'+stamp)
backup=root.parent/('before-account-facts-'+stamp)
backup.mkdir(mode=0o700)
with tarfile.open(root.parent/'account-facts.tar.gz') as archive:
    for member in archive.getmembers():
        assert member.isfile() and (stage/member.name).resolve().is_relative_to(stage)
    archive.extractall(stage,filter='data')
updates=[(p,root/p.relative_to(stage)) for p in stage.rglob('*') if p.is_file()]
previous={}
for index,(_,target) in enumerate(updates):
    if target.exists():
        saved=backup/str(index);shutil.copy2(target,saved);previous[target]=saved
    else:
        previous[target]=None
images={}
for service in ('agent-api','mcp-server','player-chat'):
    container='game-support-server-'+service+'-1'
    image=subprocess.check_output(['docker','inspect','-f','{{.Image}}',container],text=True).strip()
    tag=subprocess.check_output(['docker','inspect','-f','{{.Config.Image}}',container],text=True).strip()
    images[service]=(image,tag)
    subprocess.run(['docker','tag',image,'account-facts-rollback-'+service+':'+stamp],check=True)
portal=Path('/opt/chenwj-portfolio/public')
pages={p:p.read_text() for name in ('login.html','index.html','game.html','loading.html') if (p:=portal/name).exists()}
for page in pages: shutil.copy2(page,backup/page.name)
try:
    for source,target in updates:
        target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source,target);target.chmod(0o644)
    services=list(images)
    subprocess.run(['docker','compose','build',*services],cwd=root,check=True)
    subprocess.run(['docker','compose','up','-d','--no-deps','--wait',*services],cwd=root,check=True)
    subprocess.run(['docker','exec','game-support-server-player-chat-1','nginx','-t'],check=True)
    html=(root/'player-chat/dist/index.html').read_text()
    js=re.findall(r'(?:src|href)="(/assets/[^" ]+\.js)"',html)
    css=re.findall(r'href="(/assets/[^" ]+\.css)"',html)
    assert js and css
    preload=''.join(f'<link rel="modulepreload" crossorigin href="{p}" data-demo-preload>' for p in js)
    preload+=''.join(f'<link rel="preload" as="style" crossorigin href="{p}" data-demo-preload>' for p in css)
    for page,original in pages.items():
        text=re.sub(r'<link\b[^>]*\bdata-demo-preload[^>]*>','',original)
        assert '</head>' in text
        page.write_text(text.replace('</head>',preload+'</head>',1))
except Exception:
    for target,saved in previous.items():
        if saved: shutil.copy2(saved,target)
        elif target.exists(): target.unlink()
    for page,original in pages.items(): page.write_text(original)
    for image,tag in images.values(): subprocess.run(['docker','tag',image,tag],check=True)
    subprocess.run(['docker','compose','up','-d','--no-deps',*images],cwd=root,check=True)
    raise
print('Account facts and initial connection recovery released. Backup:',backup,flush=True)
