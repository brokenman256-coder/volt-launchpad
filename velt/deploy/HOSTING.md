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

## Free: from your own Windows PC
1. Install Node 24.
2. Download `cloudflared-windows-amd64.exe` from
   https://github.com/cloudflare/cloudflared/releases/latest into the `velt` folder.
3. Double-click `start-online.bat`. Create your admin account at http://localhost:3000, then share the
   `trycloudflare.com` address shown in the window.

Limits of this free tunnel: it is meant for testing, has no uptime guarantee, allows 200 requests at once, the address
changes every start (so update Admin → gmail → site address each time), and messages arrive after a few seconds
instead of instantly. The PC must stay on. For a fixed address, use a named Cloudflare Tunnel with your own domain.

This script has not yet been run on a real server.
