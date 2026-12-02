#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# Crear .env automáticamente tomando SCRAPERLAB_API_KEY del backend si no existe aún
if [ ! -f ".env" ]; then
  cp .env.example .env
  if [ -f "../.env" ]; then
    BACKEND_KEY=$(grep -E '^SCRAPERLAB_API_KEY=' ../.env | head -n 1 | cut -d '=' -f2- || true)
    if [ -n "$BACKEND_KEY" ]; then
      sed -i '' "s|^SCRAPERLABS_API_KEY=.*|SCRAPERLABS_API_KEY=$BACKEND_KEY|" .env
      echo "✅ .env creado automáticamente con SCRAPERLAB_API_KEY del backend."
    fi
  fi
fi

# Crear entorno virtual Python si no existe
if [ ! -d ".venv" ]; then
  echo "🐍 Creando entorno virtual Python para Nodo Residencial Antigravity..."
  python3 -m venv .venv
  source .venv/bin/activate
  pip install --upgrade pip
  pip install -r requirements.txt
else
  source .venv/bin/activate
fi

echo "🚀 Iniciando Nodo Residencial Antigravity (Mac M4) con caffeinate (sin reposo)..."
exec caffeinate -dis python3 worker.py
