# Putting Velt online

## What you need
- A server with 2 GB RAM or more, Ubuntu 24.04, and disk space for videos (up to ~100 MB per upload).
- A domain name, with an A record pointing to the server's IP address.
- A Gmail address with an app password (only for Gmail sign-in).
- Optional: a Cloudflare account for video delivery (Admin → cloudflare).

Velt keeps its database and videos on disk and runs as one long-running program, so "serverless" hosts
(Netlify, Vercel) cannot run it.

## Steps
1. Create the server and point your domain at it. Open ports 22, 80 and 443.
2. Copy the project to the server, for example: `scp -r velt root@SERVER_IP:/root/velt`
3. On the server: `sh /root/velt/deploy/setup.sh your-domain.com`
4. Create the admin account. This is only allowed from the server itself, so on your own computer run
   `ssh -L 3000:127.0.0.1:3000 root@SERVER_IP`, keep it open, and visit http://localhost:3000
5. Open https://your-domain.com, log in, and set up Admin → gmail with that address as the site address.

## Looking after it
- Logs: `journalctl -u velt -n 100`. Errors are also in `/var/lib/velt/errors.log` and Admin → monitor.
- Update: copy the new project over and run `setup.sh` again. Data stays.
- Backups are made on the same server. Copy them to another machine regularly (Admin → backups).

## Mail ports
Many hosts block the ports used to send mail. Velt tries 465, then 587. If Admin → gmail says both are blocked,
ask the host to open port 587, or choose another host.

## Trying it from your own PC first
Run `start.bat`. To let others reach it, a tunnel such as Cloudflare Tunnel works; set the environment variable
`VELT_TRUST_PROXY=1`. The PC must stay on.

This script has not yet been run on a real server.
