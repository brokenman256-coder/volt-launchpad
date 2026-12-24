# Velt

A self-hosted short-video social platform. No packages to install: it uses only Node's built-ins (Node 22.13+ or 24).

## Start (Windows)

    node server.js

or double-click `start.bat`. Open <http://localhost:3000>. On first launch you create the admin account there.
Setup only works from the computer running Velt, so nobody on your network can claim it first.

Phones on the same Wi-Fi use the "Your network" address the server prints (allow Node in the Windows Firewall prompt).
That connection is plain HTTP, so use it on a network you trust.

## Putting it on the internet

Use HTTPS in front of it, for example a Cloudflare Tunnel, and tell Velt to read the visitor's real IP:

    set VELT_TRUST_PROXY=1
    node server.js

Without that setting every visitor looks like one address and the security bot bans real people.
Only set it when all traffic comes through your proxy (also set `HOST=127.0.0.1`), otherwise visitors can fake their IP.

Other settings by environment variable: `PORT` (3000), `HOST` (0.0.0.0), `VELT_DATA` (`./data`).

## Where things are

| | |
|---|---|
| Admin dashboard | `/admin` (admins only) |
| Database, videos, backups | `data/` (not in git) |
| Restoring | [RESTORE.md](RESTORE.md) |
| Cloudflare | Admin → Cloudflare. Stream token, or R2 keys plus the CORS policy shown on that page |
| Tests | `node test/e2e.js` (throwaway data folder; ffmpeg optional) |

## What is on the site

Home feed with stories and suggestions, Reels, Explore and hashtags, photo posts (up to 10, with filters), stories that
expire after 24 hours, comments with replies and likes, @mentions, saved posts, sharing into direct messages, followers
and following lists, private accounts with follow requests, wallet and payouts, studio graphs.
Not included: live video, calls, shopping and ads.

Short videos are called **Flow** in the menus. Also: polls on posts, trending hashtags, a seek bar and playback speed on videos,
and original artwork in `public/art/`.

**Velt's own twists:** pin a comment to a moment in a video and it pops up there; give a like a mood;
lock a post behind a price (paid from the viewer's wallet straight to the creator, no platform cut, no automatic refunds);
or seal it as a time capsule until a date. Locked posts stay on this computer, never on Cloudflare.
If a creator deletes a locked post, buyers lose it; refund from the admin wallet tools if needed.

- Only reels earn view money. Photos and stories earn nothing from views.
- Cloudflare holds reels only; photos and stories stay in `data/media/`.
- Photos are redrawn in the browser before upload, which removes camera location data (GIFs and videos are sent as they are).
- An expired story leaves the site; its file stays on disk.

## Posting, and using it like an app

Press **Create**, pick or take a photo or video, and share: Velt works out which kind it is. Polls, selling and
"open it later" are switches on the same screen. On a phone, "Add to Home screen" from the browser menu gives Velt its own
icon; full-screen app mode on Android needs the site to be on HTTPS.

## Maker, hashtags and feed control

**Create → Make one for me** turns typed words into a designed picture or a 6-second animated video, in the browser
(templates, not AI; keep the screen open while a video records). Captions get hashtag suggestions. Admin → **hashtags** pins
or blocks tags, and Admin → Settings has four dials for what pulls posts up the For You feed.

## Ads

Admin → **ads**: upload a picture or video with a headline and link, choose Home, Flow or both, set start, end and a view
limit, pause or delete, and see views, clicks, click rate and why people hid it. Ads are marked "Sponsored". These are ads
you sell yourself; Velt does not connect to Google AdSense or other networks, and it does not bill advertisers.
Ad blockers may hide them for some people.

## Account safety

**Security** in the menu: change password, two-step login with an authenticator app (turn this on for your admin account),
backup codes, logged-in devices, and account deletion. Deleted content can still exist in older backups.

## Self-checks and hosting

The monitor visits the site's own pages, rebuilds a damaged database index, keeps errors in `data/errors.log`, lists
errors seen in people's browsers, and offers a debug report to download. `start.bat` and the server service start Velt
again if it stops. It does not rewrite its own code. To put it online, see `deploy/HOSTING.md`.

## Gmail sign-in (Yes or No, no codes)

Admin → gmail: enter a Gmail address, an app password (Google Account → Security → App passwords, needs 2-Step
Verification) and the address people use to open the site, then save. It turns on only if the test mail goes out.
New accounts then need a Gmail and exist only after Yes is tapped; each login asks Yes or No by mail. Older accounts add
their Gmail under Security. Accounts using an authenticator app keep using it. If Gmail stops working and you are locked
out, start Velt once with the environment variable `VELT_NO_MAIL=1`. Gmail limits how much a free account can send.

## Monitor, plugins and earning rules

Every 10 minutes (adjustable) Velt checks its database, money totals, media files, audit log and program files, repairs
safe things (abandoned uploads, overdue backup) and flags suspicious activity for you: many accounts or views from one
network, copy-paste comments, watched words, repeated reports. It does not create accounts or ban anyone, and it does not
rewrite its own code. These checks notice tampering; they cannot make any program impossible to hack.

Your own ranking code goes in `plugins/` (see the file there). Admin → Settings sets who earns from views (followers, views)
and a daily budget. Admin can also correct view counts; corrections are separate rows and never change money.

## Admin control, chats and legal requests

Admin → Settings has switches for sign-ups, posting, comments, messages and payments. On a user's page: ban, mute for
some hours, log out everywhere, open chats, and make a records file for a legal order.

Chats open only after a written reason and the admin's own two-step code; the site then makes a one-time pass that stays
inside the server and expires in 10 minutes. Every opening, chat read and records file goes in the audit log. This guards
against someone using an admin's open session. It cannot stop whoever controls the computer itself, who can read the
database file. There is no government account: answer each lawful order with a records file, and have a lawyer check it.

## Screen time

The feed leans toward what someone is into in the current sitting, using watch and on-screen time, likes, saves, shares,
profile and hashtag visits and searches. Flow plays the next video by itself, and with five or more videos it goes round again instead of running out. Admin → **insights** shows
time spent and which posts hold attention. Private messages are not read, and nothing outside Velt is tracked.
If under-18s can sign up, check the law where they live before using behavioural tracking and ads on them.

## For You

The feed puts posts like the ones you enjoy first. It learns only from activity on this site: what you watch and for how long,
likes, dislikes, comments, saves, shares, unlocks, follows and "Less like this". It goes by hashtags, caption words, creator,
format and what people with similar likes enjoyed; it does not look inside the video. Every person can see what was learned,
reset it or switch it off under **Your interests**. By default matching posts come first for as long as there are any;
Admin → Settings can mix in a percentage of other posts.

## How the rules work

- **Money** is integer cents in an append-only ledger; balances are sums of rows. Velt never sends crypto: you pay from your own wallet and paste the transaction hash. The payout fee comes out of the requested amount.
- **Views** count once per signed-in user per video per UTC day, never your own. The earn rate in force at the time of the view applies.
- **Counts** are the rows from accounts that are not banned, plus logged admin adjustments.
- **Security bot** thresholds are in Admin → Settings. It never bans an admin account (that could lock you out).
  Five wrong passwords lock the account that was tried, so someone who knows a username can lock it; you can unban from Admin → Security.
- **Deleted and removed videos** disappear from the site but the file stays in `data/media/`, so a review can restore it.
- **Video formats:** uploads are checked by content, not file name. Without Cloudflare Stream there is no transcoding, so an iPhone HEVC `.mov` may not play in some browsers.
