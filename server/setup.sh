#!/usr/bin/env bash
set -euo pipefail

echo "Starting NoDues Azure VM Setup (Ubuntu 24.04 LTS)"

# 1. Configure 4GB swap safety net (if not already present)
if ! swapon --show | grep -q '/swapfile'; then
  echo "Configuring 4GB swapfile..."
  sudo fallocate -l 4G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  sudo sysctl -w vm.swappiness=10
  echo 'vm.swappiness=10' | sudo tee -a /etc/sysctl.conf >/dev/null
fi

# 2. Install Docker Engine + Compose v2 plugin (official Ubuntu 24.04 keyring method)
if ! command -v docker >/dev/null 2>&1; then
  echo "Installing Docker Engine and Compose v2..."
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "$USER"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
mkdir -p logs

if [ ! -f .env ]; then
  echo "ERROR: $SCRIPT_DIR/.env not found. Copy azure.env.example to .env and fill in production secrets first."
  exit 1
fi

echo "Setup complete. Next:"
echo "  1) Run: newgrp docker  (or log out and back in)"
echo "  2) Ensure TCP port 5000 is allowed in Azure VM Networking (NSG)"
echo "  3) Start stack: docker compose up -d --build"
echo "  4) Verify health: curl -i http://127.0.0.1:5000/api/health"
