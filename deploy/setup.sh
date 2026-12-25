#!/usr/bin/env bash
# One-command deploy on a fresh Ubuntu server (AWS EC2, Lightsail, DigitalOcean, ...).
#
#   git clone <your repo> twiggy && cd twiggy
#   bash deploy/setup.sh                    # HTTPS at https://<public-ip>.sslip.io
#   bash deploy/setup.sh twiggy.example.com # or your own domain (point its A record here first)
#
# Safe to run again: it pulls nothing, rebuilds the app and keeps the database.
set -euo pipefail
cd "$(dirname "$0")/.."

# 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker..."
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi
DOCKER="docker"
docker info >/dev/null 2>&1 || DOCKER="sudo docker"

# 2. Genie's model key, in the repo's .env (never committed)
touch .env
if ! grep -qE '^(GEMINI_API_KEY|GOOGLE_API_KEY|ANTHROPIC_API_KEY)=.+' .env; then
  echo "Genie needs a model key. Paste your Gemini API key (input hidden), or press Enter to skip:"
  read -rs KEY || true
  echo
  if [ -n "${KEY:-}" ]; then
    echo "GEMINI_API_KEY=$KEY" >> .env
  else
    echo "Skipped: the MCP server works without it; Genie (the web chat) will say it has no key."
  fi
fi
chmod 600 .env

# 3. Domain and database password, in deploy/.env (kept between runs)
ENV_FILE=deploy/.env
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
if ! grep -q '^POSTGRES_PASSWORD=' "$ENV_FILE"; then
  echo "POSTGRES_PASSWORD=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)" >> "$ENV_FILE"
fi
DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  DOMAIN="$(grep '^DOMAIN=' "$ENV_FILE" | cut -d= -f2- || true)"
fi
if [ -z "$DOMAIN" ]; then
  IP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
  DOMAIN="${IP//./-}.sslip.io"
fi
sed -i '/^DOMAIN=/d' "$ENV_FILE"
echo "DOMAIN=$DOMAIN" >> "$ENV_FILE"

# 4. Build and start
$DOCKER compose -f deploy/docker-compose.prod.yml --env-file "$ENV_FILE" up -d --build

# 5. Check that the internet can reach ports 80 and 443 (Let's Encrypt needs them for the certificate)
echo "Checking that Caddy answers on this server..."
for _ in $(seq 1 15); do
  curl -s -o /dev/null -m 3 -H "Host: $DOMAIN" http://127.0.0.1/ && break
  sleep 2
done
PUBLIC_IP="$(curl -fsS -m 5 https://checkip.amazonaws.com | tr -d '[:space:]' || true)"
if [ -z "${SKIP_PORT_CHECK:-}" ] && [ -n "$PUBLIC_IP" ] && ! curl -s -o /dev/null -m 6 "http://$PUBLIC_IP/"; then
  echo
  echo "Port 80 is not reachable from the internet, so HTTPS cannot start."
  # On EC2, name the security group to fix (instance metadata, IMDSv2).
  T="$(curl -s -m 2 -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' || true)"
  if [ -n "$T" ]; then
    SG="$(curl -s -m 2 -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/security-groups | tr '\n' ' ')"
    echo "This instance's security group(s): $SG"
  fi
  echo "In the AWS Console: EC2 → Security Groups → select that group → Inbound rules → Edit inbound rules → add:"
  echo "    HTTP   TCP 80   0.0.0.0/0"
  echo "    HTTPS  TCP 443  0.0.0.0/0"
  echo "Save, then run this script again: bash deploy/setup.sh"
  echo "(If the rules are already there, skip this check: SKIP_PORT_CHECK=1 bash deploy/setup.sh)"
  exit 1
fi

# 6. Wait until it answers over HTTPS (the first certificate can take a minute)
echo "Waiting for https://$DOMAIN ..."
for _ in $(seq 1 36); do
  if curl -fsS "https://$DOMAIN/api/health" >/dev/null 2>&1; then
    echo
    echo "Twiggy is live:"
    echo "  Web app (Genie):  https://$DOMAIN"
    echo "  MCP server:       https://$DOMAIN/mcp"
    echo "  Test token:       curl -s -X POST https://$DOMAIN/api/eval/token -H 'content-type: application/json' \\"
    echo "                      -d '{\"diet\":\"veg\",\"allergens\":[\"peanut\"],\"city\":\"Bengaluru\",\"budget\":500}'"
    exit 0
  fi
  sleep 5
done
echo "Not answering over HTTPS yet. Check that ports 80 and 443 are open, then:"
echo "  $DOCKER compose -f deploy/docker-compose.prod.yml --env-file $ENV_FILE logs --tail 50"
exit 1
