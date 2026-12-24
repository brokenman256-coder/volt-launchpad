#!/bin/sh
# Sets up Velt on a fresh Ubuntu 24.04 server. Run as root from the copied project:  sh velt/deploy/setup.sh your-domain.com
set -eu
DOMAIN="${1:?usage: sh velt/deploy/setup.sh your-domain.com}"
echo "$DOMAIN" | grep -Eq '^[a-z0-9.-]+\.[a-z]{2,}$' || { echo "That does not look like a domain"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"

apt-get update
apt-get install -y curl ca-certificates caddy
if ! node --version 2>/dev/null | grep -q '^v24'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/node-setup.sh
  sh /tmp/node-setup.sh
  apt-get install -y nodejs
fi

id velt >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin velt
mkdir -p /opt/velt/velt /var/lib/velt
# Program files only; your data folder is never overwritten.
(cd "$SRC" && tar cf - --exclude=./data .) | (cd /opt/velt/velt && tar xf -)
chown -R root:root /opt/velt
chown -R velt:velt /var/lib/velt
chmod 700 /var/lib/velt

cp "$SRC/deploy/velt.service" /etc/systemd/system/velt.service
printf '%s {\n\treverse_proxy 127.0.0.1:3000\n}\n' "$DOMAIN" > /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable velt caddy
systemctl restart velt caddy
echo "Velt is running. Create your admin account through an SSH tunnel (see deploy/HOSTING.md)."
