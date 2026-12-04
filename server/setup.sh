#!/usr/bin/env bash
set -euo pipefail

echo "Starting NoDues Azure VM Setup (Ubuntu 24.04 LTS)"

# 1. Configure 4GB swap safety net (idempotent)
if ! swapon --show | grep -q '/swapfile'; then
  if [ ! -f /swapfile ]; then
    echo "Allocating 4GB swapfile..."
    sudo fallocate -l 4G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
  fi
  sudo swapon /swapfile
fi

if ! grep -qF '/swapfile ' /etc/fstab; then
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

sudo sysctl -w vm.swappiness=10 >/dev/null
if ! grep -qF 'vm.swappiness=10' /etc/sysctl.conf; then
  echo 'vm.swappiness=10' | sudo tee -a /etc/sysctl.conf >/dev/null
fi

# 2. Install Docker Engine + Compose v2 plugin (official Ubuntu 24.04 keyring method)
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Installing Docker Engine and Compose v2..."
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

# Ensure current user is in the docker group (matching container UID 1000)
if ! id -nG "$USER" | grep -qw docker; then
  sudo usermod -aG docker "$USER"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Ensure ./logs is owned by UID/GID 1000 (matching container 'node' user)
mkdir -p logs
sudo chown -R 1000:1000 logs
chmod 775 logs

if [ ! -f .env ]; then
  echo "ERROR: $SCRIPT_DIR/.env not found. Copy azure.env.example to .env and fill in production secrets first."
  exit 1
fi

echo "Setup complete. Next:"
echo "  1) Run: newgrp docker  (or log out and back in)"
echo "  2) Ensure TCP ports 80 and 443 are allowed in Azure VM Networking (NSG)"
echo "  3) Ensure Namify A record api.nodues-arcclub.tech points to this VM's static Public IP"
echo "  4) Start stack: docker compose up -d --build"
echo "  5) Verify health: curl -i http://127.0.0.1:5000/api/health && curl -i https://api.nodues-arcclub.tech/api/health"
