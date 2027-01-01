# The live site on a Raspberry Pi

Visitors reach the site through a **Cloudflare Tunnel**, at an address of your own with HTTPS. You reach the Pi over
**Tailscale**, to look at the site privately and to update it. No port is opened in your router: the Pi calls Cloudflare and
Tailscale, not the other way round.

```
visitor ── https://your address ── Cloudflare ── cloudflared ┐
                                                             ├─ app ── PostgreSQL     (Docker, on the Pi)
you ────── https://<pi>.<tailnet>.ts.net ── tailscale serve ─┘
```

## What you need

- A Raspberry Pi 4 or 5 with 2 GB of memory or more, a **64-bit** system (`uname -m` says `aarch64`) and about 6 GB of free space,
  better on an SSD than on an SD card, because of the database. With 2 GB, use a system without a desktop, and run nothing else
  that is large on it.
- [Docker](https://docs.docker.com/engine/install/debian/), from Docker's own packages, and [Tailscale](https://tailscale.com/docs/install/linux) on the Pi.
- For the public address: a free Cloudflare account and [a domain on it](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/).
  Cloudflare only gives a tunnel a lasting address on a domain whose DNS it runs.

## 1. Start it, for yourself only

```bash
git clone https://github.com/bofadesium/Walkitecture.git && cd Walkitecture
cat > .env <<EOF
COMPOSE_FILE=docker-compose.yml:docker-compose.pi.yml
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
EOF
chmod 600 .env
docker compose up -d             # downloads about 0.6 GB
tailscale serve --bg 8000        # may need sudo
```

The Pi doesn't build the app, because one step of that needs 1.3 GB of memory by itself. GitHub builds it from `main` and puts it on
[ghcr.io](https://github.com/bofadesium/Walkitecture/pkgs/container/walkitecture). If the download is refused, that package is still
private: its owner can make it public under **Package settings** > **Change visibility**. That can't be undone, but there is nothing
in it that isn't in this repository.

`tailscale serve status` prints the address. Only devices in your tailnet can open it. More settings are in
[`.env.example`](../.env.example): `OPENAI_API_KEY` for the AI, and `SEED_USERNAME` with `SEED_PASSWORD` for a demo account.

The app reads one drawing at a time and gets 1.2 GB of memory, which fits a Pi with 2 GB. With more memory, `PARSE_WORKERS=2` and
`BACKEND_MEMORY_LIMIT=3g` let it read two at a time.

## 2. Make it public

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/tunnels), under **Networking** > **Tunnels**, create a tunnel. Under
   **Install and Run** there is a command with a long token in it. Don't run the command, only copy the token.
2. On the Pi, add two lines to `.env`. The token lets anyone run your tunnel, so it belongs nowhere else:

   ```bash
   COMPOSE_PROFILES=public
   TUNNEL_TOKEN=            # the token
   ```

3. `docker compose up -d`. The dashboard shows the tunnel as **Healthy**.
4. In the tunnel, choose **Add route** > **Published application**, pick the address, and enter `http://backend:8000` as the
   **Service URL**.

To take the site off the internet again: `docker compose stop cloudflared`. It stays there for you over Tailscale.

## Raspberry Pi OS leaves out two protections

Both are about files that strangers upload. An up-to-date Ubuntu Server for the Raspberry Pi has both.

- **The memory limit.** Raspberry Pi OS turns it off, and Docker then ignores `BACKEND_MEMORY_LIMIT`. Turn it on by adding
  `cgroup_enable=memory cgroup_memory=1` to the end of the one line in `/boot/firmware/cmdline.txt`, and restart the Pi.
  `cat /sys/fs/cgroup/cgroup.controllers` should then list `memory`.
- **The sandbox's lock on files and network** (Linux's Landlock). The system's kernel is built without it. Uploads are still read
  without the secrets and with limits on time and memory, but a file made to take over the DWG converter could reach other devices in
  your home network. `docker compose logs backend | grep -i landlock` shows which one you have.

## Update it

GitHub has the new version ready about 10 minutes after something is merged into `main`, once all its checks have passed.
Over Tailscale, from any of your computers:

```bash
ssh <pi> 'cd Walkitecture && git pull --ff-only && docker compose pull && docker compose up -d && docker image prune -f'
```

## Bring the accounts and plans along, and keep copies

Everything is in the database: accounts, plans and uploaded files. On the old server, in its folder, and then on the Pi:

```bash
docker compose exec -T db pg_dump -U walkitecture -Fc walkitecture > walkitecture.dump       # old server

docker compose stop backend                                                                 # Pi: replaces what is there
docker compose exec -T db pg_restore -U walkitecture -d walkitecture --clean --if-exists --no-owner < walkitecture.dump
docker compose up -d                                                                        # brings an older database up to date
```

Everyone has to log in again. The first command is also how to make a backup on the Pi. Keep it on another computer.

## Good to know

- Cloudflare's free plan takes uploads of up to 100 MB. The site takes 25 MB.
- The site is only up while the Pi, its power and your internet connection are.
