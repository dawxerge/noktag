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
  echo "    Yeni .env olusturuldu. Istersen ADMIN_PASSCODE ve TELEGRAM_BOT_TOKEN degerlerini .env icine ekle."
fi

mkdir -p "$APP_DIR/data" /var/www/certbot
chown -R 1000:1000 "$APP_DIR/data"

echo "==> [3/6] Uygulama container olarak derlenip baslatiliyor..."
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
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
    }
}
EOF
ln -sf /etc/nginx/sites-available/"$DOMAIN" /etc/nginx/sites-enabled/"$DOMAIN"
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" -d "www.$DOMAIN" --email "$EMAIL" --agree-tos --no-eff-email --non-interactive

echo "==> [5/6] Kalici HTTPS Nginx yapilandirmasi aktif ediliyor..."
cp "$APP_DIR/nginx/${DOMAIN}.conf" /etc/nginx/sites-available/"$DOMAIN"
nginx -t && systemctl reload nginx

echo "==> [6/6] Firewall (UFW) ayarlarini hatirlatma:"
echo "    sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable"
echo ""
echo "TAMAMLANDI! Canli kontrol: curl -s https://${DOMAIN}/api/health"
