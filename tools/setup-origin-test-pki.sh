#!/bin/bash
# Fictional, ephemeral CA. NEVER use as actual trust material.
set -euo pipefail
umask 077
cd "${1:?private pre-created output directory required}"
touch index.txt; echo 1000 > serial; echo 1000 > crlnumber; mkdir newcerts
cat > ca.cnf <<'CONF'
[ca]
default_ca = local
[local]
dir = .
database = $dir/index.txt
new_certs_dir = $dir/newcerts
certificate = $dir/root.pem
private_key = $dir/root.key
serial = $dir/serial
crlnumber = $dir/crlnumber
default_md = sha256
default_days = 7
default_crl_days = 1
policy = names
unique_subject = no
x509_extensions = leaf
[names]
commonName = supplied
[leaf]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = emailProtection
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
CONF
openssl req -new -x509 -newkey rsa:2048 -nodes -days 7 -sha256 -keyout root.key -out root.pem -subj '/CN=Mila Fictional Test CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' -addext 'subjectKeyIdentifier=hash' 2>/dev/null
for name in supplier other revoked; do
  openssl req -new -newkey rsa:2048 -nodes -keyout "$name.key" -out "$name.csr" -subj "/CN=Mila Fictional $name" 2>/dev/null
  openssl ca -batch -config ca.cnf -in "$name.csr" -out "$name.pem" -notext 2>/dev/null
done
# Explicitly expired certificate; sign still succeeds, verification must not.
openssl req -new -newkey rsa:2048 -nodes -keyout expired.key -out expired.csr -subj '/CN=Mila Fictional expired' 2>/dev/null
openssl ca -batch -config ca.cnf -in expired.csr -out expired.pem -notext -startdate 20200101000000Z -enddate 20210101000000Z 2>/dev/null
openssl ca -batch -config ca.cnf -revoke revoked.pem 2>/dev/null
openssl ca -batch -config ca.cnf -gencrl -out current.crl.pem 2>/dev/null
openssl ca -batch -config ca.cnf -gencrl -out expired.crl.pem -crl_lastupdate 20200101000000Z -crl_nextupdate 20200102000000Z 2>/dev/null
# independent untrusted self-signed signer
openssl req -new -x509 -nodes -newkey rsa:2048 -days 7 -keyout stranger.key -out stranger.pem -subj '/CN=Mila Fictional Untrusted Stranger' -addext 'basicConstraints=critical,CA:FALSE' -addext 'keyUsage=critical,digitalSignature' -addext 'extendedKeyUsage=emailProtection' 2>/dev/null
