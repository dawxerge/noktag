#!/usr/bin/env bash
set -euo pipefail

DOMAIN="blacknet.ge"
APP_DIR="$(pwd)"
EMAIL="${1:-}"

if [ -z "$EMAIL" ]; then
  echo "Kullanim: sudo ./deploy-ubuntu.sh admin@blacknet.ge"
  exit 1
fi

echo "==> [1/6] Paketler guncelleniyor (nginx, certbot, docker)..."
apt-get update -y
apt-get install -y curl ca-certificates nginx certbot python3-certbot-nginx docker.io docker-compose-plugin

systemctl enable --now docker
systemctl enable --now nginx

echo "==> [2/6] .env dosyasi kontrol ediliyor..."
if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  ENC_KEY="$(openssl rand -hex 32)"
  SES_KEY="$(openssl rand -hex 32)"
  WH_KEY="$(openssl rand -hex 24)"
  sed -i "s|^DROP_ENCRYPTION_KEY=.*|DROP_ENCRYPTION_KEY=${ENC_KEY}|" "$APP_DIR/.env"
  echo "SESSION_SECRET=${SES_KEY}" >> "$APP_DIR/.env"
  sed -i "s|^TELEGRAM_WEBHOOK_SECRET=.*|TELEGRAM_WEBHOOK_SECRET=${WH_KEY}|" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  echo "    Yeni .env olusturuldu."
fi

# Bos host port bul (3000 baska bir uygulama tarafindan kullaniliyorsa 3005+ sec)
HOST_PORT="$(grep -E '^HOST_PORT=' "$APP_DIR/.env" | cut -d= -f2- || true)"
if [ -z "$HOST_PORT" ]; then
  if ss -tlnp 2>/dev/null | grep -qE ':3000[[:space:]]'; then
    for CANDIDATE in 3005 3006 3007 3008 3009 3010 3080; do
      if ! ss -tlnp 2>/dev/null | grep -qE ":${CANDIDATE}[[:space:]]"; then
        HOST_PORT="$CANDIDATE"
        break
      fi
    done
    HOST_PORT="${HOST_PORT:-3005}"
    echo "    UYARI: 3000 portu dolu oldugu icin HOST_PORT=${HOST_PORT} secildi."
  else
    HOST_PORT="3000"
  fi
  echo "HOST_PORT=${HOST_PORT}" >> "$APP_DIR/.env"
fi
export HOST_PORT

mkdir -p "$APP_DIR/data" /var/www/certbot
chown -R 1000:1000 "$APP_DIR/data"

echo "==> [3/6] Uygulama container olarak derlenip baslatiliyor (port ${HOST_PORT})..."
docker compose up -d --build

echo "==> [4/6] Gecici HTTP Nginx yapilandirmasi ile SSL aliniyor..."
cat > /etc/nginx/sites-available/"$DOMAIN" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN} www.${DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        proxy_pass http://127.0.0.1:${HOST_PORT};
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
    }
}
EOF
ln -sf /etc/nginx/sites-available/"$DOMAIN" /etc/nginx/sites-enabled/"$DOMAIN"
nginx -t && systemctl reload nginx

CERT_DOMAINS=(-d "$DOMAIN")
if getent hosts "www.${DOMAIN}" >/dev/null 2>&1; then
  CERT_DOMAINS+=(-d "www.${DOMAIN}")
else
  echo "    NOT: www.${DOMAIN} DNS kaydi bulunamadi, SSL yalnizca ${DOMAIN} icin alinacak."
fi

if certbot certonly --webroot -w /var/www/certbot "${CERT_DOMAINS[@]}" --email "$EMAIL" --agree-tos --no-eff-email --non-interactive; then
  echo "==> [5/6] Kalici HTTPS Nginx yapilandirmasi aktif ediliyor..."
  sed "s|http://127.0.0.1:3000|http://127.0.0.1:${HOST_PORT}|g" "$APP_DIR/nginx/${DOMAIN}.conf" > /etc/nginx/sites-available/"$DOMAIN"
  nginx -t && systemctl reload nginx
else
  echo ""
  echo "UYARI: SSL sertifikasi alinamadi! Site simdilik HTTP (port 80) uzerinden calisir."
  echo "       Muhtemel sebepler:"
  echo "       1) DNS A kaydi henuz bu sunucunun IP adresine (89.168.113.10) yonlenmemis olabilir."
  echo "       2) 80 numarali port firewall (ufw veya saglayici paneli) tarafindan engelleniyor olabilir."
  echo "       3) Cloudflare proxy (turuncu bulut) aciksa DNS Only (gri bulut) yapip tekrar dene."
  echo "       Duzelttikten sonra tekrar calistir: sudo certbot --nginx -d ${DOMAIN}"
fi

echo "==> [6/6] Firewall (UFW) ayarlarini hatirlatma:"
echo "    sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable"
echo ""
echo "TAMAMLANDI! Canli kontrol: curl -s http://127.0.0.1:${HOST_PORT}/api/health"
