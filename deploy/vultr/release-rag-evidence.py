from pathlib import Path
import subprocess,tarfile,time,shutil
root=Path('/opt/game-support-deploy/game-support-agent');portal=Path('/opt/chenwj-portfolio');stage=root.parent/'rag-evidence-stage'
stamp=str(int(time.time()));backup=root.parent/('before-rag-evidence-'+stamp);backup.mkdir(mode=0o700)
with tarfile.open(root.parent/'rag-evidence.tar.gz') as bundle:
    for m in bundle.getmembers():assert m.isfile() and (stage/m.name).resolve().is_relative_to(stage)
    bundle.extractall(stage,filter='data')
updates=[(p,root/p.relative_to(stage)) for p in stage.rglob('*') if p.is_file()]
updates.extend([(stage/'deploy/portfolio/server.py',portal/'server.py'),(stage/'deploy/portfolio/login-four.js',portal/'public/portfolio-assets/login-four.js'),(stage/'deploy/portfolio/controls.css',portal/'public/portfolio-assets/controls.css')])
previous={}
for i,destination in enumerate(destination for _,destination in updates):
    if destination.exists():
        saved=backup/str(i);shutil.copy2(destination,saved);previous[destination]=saved
nginx=Path('/etc/nginx/sites-enabled/game-support-demo').resolve();nginx_text=nginx.read_text();shutil.copy2(nginx,backup/'nginx.conf')
assert 'location @portfolio_login { return 303 /login; }' in nginx_text or 'location @portfolio_login { return 303 /login?next=$uri; }' in nginx_text
pages={}
for name in ('index.html','loading.html'):
    p=portal/'public'/name;pages[p]=p.read_text();shutil.copy2(p,backup/name)
services=('agent-api','mcp-server','player-chat');images={}
for service in services:
    container='game-support-server-'+service+'-1'
    image=subprocess.check_output(['docker','inspect','-f','{{.Image}}',container],text=True).strip()
    tag=subprocess.check_output(['docker','inspect','-f','{{.Config.Image}}',container],text=True).strip()
    images[service]=(image,tag);subprocess.run(['docker','tag',image,'rag-evidence-rollback-'+service+':'+stamp],check=True)
try:
    for source,destination in updates:
        destination.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source,destination);destination.chmod(0o644)
    for p,s in pages.items():
        link='<link rel="stylesheet" href="/portfolio-assets/controls.css?v=20261005rag">'
        if link not in s:p.write_text(s.replace('</head>',link+'</head>'))
    nginx.write_text(nginx_text.replace('location @portfolio_login { return 303 /login; }','location @portfolio_login { return 303 /login?next=$uri; }'))
    subprocess.run(['nginx','-t'],check=True)
    subprocess.run(['docker','compose','build',*services],cwd=root,check=True)
    subprocess.run(['docker','cp',str(stage/'deploy/vultr/fix-demo-ticket-ids.py'),'game-support-server-agent-api-1:/tmp/fix-demo-ticket-ids.py'],check=True)
    subprocess.run(['docker','exec','-e','PYTHONPATH=/app','game-support-server-agent-api-1','python','/tmp/fix-demo-ticket-ids.py'],check=True)
    subprocess.run(['docker','compose','up','-d','--no-deps','--wait',*services],cwd=root,check=True)
    subprocess.run(['systemctl','restart','chenwj-portfolio'],check=True)
    subprocess.run(['systemctl','reload','nginx'],check=True)
except Exception:
    for destination,saved in previous.items():shutil.copy2(saved,destination)
    for p,s in pages.items():p.write_text(s)
    nginx.write_text(nginx_text)
    for image,tag in images.values():subprocess.run(['docker','tag',image,tag],check=True)
    subprocess.run(['docker','compose','up','-d','--no-deps',*services],cwd=root,check=True)
    subprocess.run(['systemctl','restart','chenwj-portfolio'],check=True)
    subprocess.run(['systemctl','reload','nginx'],check=True)
    raise
print('Released RAG evidence and interface fixes. Backup:',backup,flush=True)
