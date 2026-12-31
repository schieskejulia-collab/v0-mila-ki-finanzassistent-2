"""Build-time only: install the exact signature/hash-pinned veraPDF release."""
from hashlib import sha256
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import zipfile

URL = 'https://software.verapdf.org/rel/1.28/verapdf-greenfield-1.28.2-installer.zip'
ZIP_SHA = 'd1693a5f0bf0997180f6d97e8a5568b0cf39e27eee338d439c8adb58435c1e89'
JAR_SHA = '442bf0d7f53f9ce30caa7b4d350ca9b0d86084b8cafe60ed4e6d67778a597c22'
KEY = '13DD102B4DD69354D12DE5A83184863278B17FE7'
DEST = Path('/opt/verapdf/bin/greenfield-apps-1.28.2.jar')

def obtain(url, target, maximum):
    with urllib.request.urlopen(url,timeout=90) as r:
        data=r.read(maximum+1)
    if not 0 < len(data) <= maximum:
        raise ValueError('download size')
    target.write_bytes(data)
    return sha256(data).hexdigest()

def main():
    with tempfile.TemporaryDirectory(prefix='verapdf-build-') as tmp:
        p=Path(tmp); archive=p/'installer.zip'; sig=p/'installer.zip.asc'; key=p/'key.asc'
        if obtain(URL,archive,64*1024*1024)!=ZIP_SHA:
            raise ValueError('veraPDF installer hash mismatch')
        obtain(URL+'.asc',sig,64*1024)
        obtain('https://software.verapdf.org/keys/KEY',key,256*1024)
        home=p/'gnupg';home.mkdir(mode=0o700)
        gpg=['gpg','--batch','--no-auto-key-retrieve','--homedir',str(home)]
        subprocess.run(gpg+['--import',str(key)],check=True,capture_output=True,timeout=30)
        check=subprocess.run(gpg+['--status-fd','1','--verify',str(sig),str(archive)],check=True,capture_output=True,text=True,timeout=30)
        signatures=[l.split() for l in check.stdout.splitlines() if l.startswith('[GNUPG:] VALIDSIG ')]
        if len(signatures)!=1 or signatures[0][2]!=KEY or signatures[0][-1]!=KEY:
            raise ValueError('veraPDF signing fingerprint mismatch')
        installer=p/'install.jar'
        with zipfile.ZipFile(archive) as z:
            jars=[i for i in z.infolist() if Path(i.filename).name.startswith('verapdf-izpack-installer') and i.filename.endswith('.jar')]
            if len(jars)!=1 or not 0<jars[0].file_size<=64*1024*1024:
                raise ValueError('unexpected installer layout')
            installer.write_bytes(z.read(jars[0]))
        # Linux pack layout from the upstream v1.28.2 docker-install.xml.
        cfg=p/'install.xml'
        cfg.write_text('''<?xml version="1.0" encoding="UTF-8"?>
<AutomatedInstallation langpack="eng">
 <com.izforge.izpack.panels.htmlhello.HTMLHelloPanel id="welcome"/>
 <com.izforge.izpack.panels.target.TargetPanel id="install_dir"><installpath>/opt/verapdf</installpath></com.izforge.izpack.panels.target.TargetPanel>
 <com.izforge.izpack.panels.packs.PacksPanel id="sdk_pack_select">
  <pack index="0" name="veraPDF GUI" selected="true"/>
  <pack index="1" name="veraPDF Mac and *nix Scripts" selected="true"/>
  <pack index="2" name="veraPDF Validation model" selected="false"/>
  <pack index="3" name="veraPDF Documentation" selected="false"/>
  <pack index="4" name="veraPDF Sample Plugins" selected="false"/>
 </com.izforge.izpack.panels.packs.PacksPanel>
 <com.izforge.izpack.panels.install.InstallPanel id="install"/>
 <com.izforge.izpack.panels.finish.FinishPanel id="finish"/>
</AutomatedInstallation>''')
        subprocess.run(['java','-Djava.awt.headless=true','-jar',str(installer),str(cfg)],cwd=p,check=True,timeout=90)
    if not DEST.is_file() or DEST.is_symlink() or sha256(DEST.read_bytes()).hexdigest()!=JAR_SHA:
        raise ValueError('veraPDF installed JAR hash mismatch')
    DEST.chmod(0o644)
    print('veraPDF 1.28.2: installer signature, archive hash and runtime JAR hash verified',flush=True)

if __name__=='__main__': main()
