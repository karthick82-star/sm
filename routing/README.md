# Self-hosted routing (OSRM)

The app uses the public OSRM demo server by default. It is rate-limited and has no uptime promise, so host your own
before real users. (These steps follow OSRM's documented Docker workflow; I could not run Docker in my sandbox, so
test them on your machine.)

```bash
cd routing && mkdir -p data && cd data
wget https://download.geofabrik.de/asia/india/southern-zone-latest.osm.pbf     # ~250 MB, covers Tamil Nadu
cd ..
docker run -t -v "$PWD/data:/data" ghcr.io/project-osrm/osrm-backend osrm-extract -p /opt/car.lua /data/southern-zone-latest.osm.pbf
docker run -t -v "$PWD/data:/data" ghcr.io/project-osrm/osrm-backend osrm-partition /data/southern-zone-latest.osrm
docker run -t -v "$PWD/data:/data" ghcr.io/project-osrm/osrm-backend osrm-customize /data/southern-zone-latest.osrm
docker compose up -d
curl "http://localhost:5000/route/v1/driving/78.7047,10.7905;78.0766,10.9601?overview=false"   # Trichy → Karur test
```

Extraction needs several GB of RAM. The app is served over HTTPS, so browsers block calls to a plain `http://` OSRM
(mixed content): put it behind HTTPS (Caddy / nginx + Let's Encrypt, or Cloudflare Tunnel), then set
`VITE_OSRM_URL=https://routing.yourdomain.com` in `.env` / Netlify. Add that origin to your server's CORS allow-list.
