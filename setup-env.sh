#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="$(pwd)/.env"
echo "=================================================="
echo "  blacknet.ge - Interaktif Sunucu Ayar Sihirbazi"
echo "=================================================="
echo "(Gizli degerler yazarken ekranda gorunmez.)"
echo ""

read -r -p "Domain [blacknet.ge]: " INPUT_DOMAIN
DOMAIN="${INPUT_DOMAIN:-blacknet.ge}"

read -r -p "Host portu [3005]: " INPUT_PORT
HOST_PORT="${INPUT_PORT:-3005}"

read -r -p "Yonetici sifresi (ADMIN_PASSCODE, bos birakirsan degismez): " -s INPUT_ADMIN
echo ""
read -r -p "Telegram Bot Token (@BotFather, opsiyonel): " -s INPUT_TG
echo ""
read -r -p "TronGrid API Key (opsiyonel): " -s INPUT_TRON
echo ""

ENC_KEY="$(openssl rand -hex 32)"
SES_KEY="$(openssl rand -hex 32)"
WH_KEY="$(openssl rand -hex 24)"
PG_PASS="$(openssl rand -hex 24)"

# Mevcut anahtar varsa koru
if [ -f "$ENV_FILE" ]; then
  EXISTING_ENC="$(grep -E '^DROP_ENCRYPTION_KEY=' "$ENV_FILE" | cut -d= -f2- || true)"
  EXISTING_SES="$(grep -E '^SESSION_SECRET=' "$ENV_FILE" | cut -d= -f2- || true)"
  EXISTING_WH="$(grep -E '^TELEGRAM_WEBHOOK_SECRET=' "$ENV_FILE" | cut -d= -f2- || true)"
  EXISTING_PG="$(grep -E '^PG_PASSWORD=' "$ENV_FILE" | cut -d= -f2- || true)"
  EXISTING_ADMIN="$(grep -E '^ADMIN_PASSCODE=' "$ENV_FILE" | cut -d= -f2- || true)"
  EXISTING_TG="$(grep -E '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" | cut -d= -f2- || true)"
  EXISTING_TRON="$(grep -E '^TRONGRID_API_KEY=' "$ENV_FILE" | cut -d= -f2- || true)"
  [ -n "$EXISTING_ENC" ] && ENC_KEY="$EXISTING_ENC"
  [ -n "$EXISTING_SES" ] && SES_KEY="$EXISTING_SES"
  [ -n "$EXISTING_WH" ] && WH_KEY="$EXISTING_WH"
  [ -n "$EXISTING_PG" ] && PG_PASS="$EXISTING_PG"
  [ -z "$INPUT_ADMIN" ] && INPUT_ADMIN="$EXISTING_ADMIN"
  [ -z "$INPUT_TG" ] && INPUT_TG="$EXISTING_TG"
  [ -z "$INPUT_TRON" ] && INPUT_TRON="$EXISTING_TRON"
fi

umask 077
cat > "$ENV_FILE" <<EOF
PORT=3000
HOST_PORT=${HOST_PORT}
NODE_ENV=production
APP_URL=https://${DOMAIN}
CORS_ORIGIN=https://${DOMAIN},https://www.${DOMAIN}
PG_HOST=postgres
PG_PORT=5432
PG_USER=blacknet
PG_DATABASE=blacknet
PG_PASSWORD=${PG_PASS}
DROP_ENCRYPTION_KEY=${ENC_KEY}
SESSION_SECRET=${SES_KEY}
ADMIN_PASSCODE=${INPUT_ADMIN}
TELEGRAM_BOT_TOKEN=${INPUT_TG}
TELEGRAM_WEBHOOK_SECRET=${WH_KEY}
TRONGRID_API_KEY=${INPUT_TRON}
EOF

echo ""
echo ".env dosyasi guvenli izinlerle (600) kaydedildi: $ENV_FILE"
if command -v docker >/dev/null 2>&1 && [ -f docker-compose.yml ]; then
  read -r -p "PostgreSQL ve uygulama containerlari simdi baslatilsin mi? (e/H): " RESTART_NOW
  if [[ "$RESTART_NOW" =~ ^[eEyY]$ ]]; then
    docker compose up -d --build
    echo "Sunucu guncellendi! Kontrol: curl -s https://${DOMAIN}/api/health"
  fi
fi
