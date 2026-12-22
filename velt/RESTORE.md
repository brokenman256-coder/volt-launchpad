# Restoring a backup

Everything you own is in `data/`: the database (`app.db`), every video and avatar (`media/`), and backups (`backups/`).

1. Stop the server (Ctrl+C in its window).
2. Replace `data/app.db` with a backup file: copy `data/backups/<timestamp>-<trigger>.db` over it.
3. Delete `data/app.db-wal` and `data/app.db-shm` if they exist. Skipping this can bring back the newer data you are trying to undo.
4. Start the server again.

A backup `.db` holds the database. Its `.manifest.json` lists the media files that existed then; the files stay in `data/media/`.
If the whole machine is lost, use a **Full (.tar)** download from the dashboard: unpack it (`tar -xf file.tar`) into a new `data/` folder, and keep `app.db` and `media/` there.

Backups on the same disk do not protect against disk failure or an intruder on this machine. Download a full backup to another drive regularly.
The full download does not include your Cloudflare token.
