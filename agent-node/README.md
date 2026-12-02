# Nodo Residencial Antigravity (Mac M4)

Daemon saliente 24/7 que conecta tu **Mac M4** con el Backlog en producción de ScraperLabs (`https://scraperlabs.com.co/admin/backlog`) sin abrir puertos, sin Cloudflare Tunnel y sin Tailscale.

## 1. Preparar Producción (una sola vez)

1. Crear la tabla DynamoDB `ScraperLab-AgentTasks` en AWS (`us-east-1`):
   ```bash
   cd /Users/ldreyes/Documents/Proyectos/github/scraperlabs-backend
   npm run init:agent-tasks
   ```
2. Desplegar el backend actualizado a AWS:
   ```bash
   npm run deploy
   ```
3. Validar y desplegar el frontend `scraperlabs-web`:
   ```bash
   cd /Users/ldreyes/Documents/Proyectos/github/scraperlabs-web
   npm run lint && npm run build
   git add -A && git commit -m "feat(backlog): nodo residencial antigravity m4 en produccion" && git push
   ```

## 2. Encender el Nodo Residencial en tu Mac M4

```bash
cd /Users/ldreyes/Documents/Proyectos/github/scraperlabs-backend/agent-node
chmod +x start-node.sh
./start-node.sh
```

- La primera vez crea el `.venv`, instala `google-antigravity` + `httpx` + `python-dotenv` y copia tu `SCRAPERLAB_API_KEY` desde `../.env`.
- Corre bajo `caffeinate -dis` para que tu Mac M4 siga procesando con la pantalla apagada.
- En menos de 15 segundos verás **`🟢 Nodo Residencial: Mac M4 — En línea`** desde tu celular en `https://scraperlabs.com.co/admin/backlog`.

## 3. Operación desde el Celular

1. Entra a `https://scraperlabs.com.co/admin/backlog`.
2. Crea una idea seleccionando proyecto (`Oferty`, `Influenty`, `ScraperLabs`) y capa (`Frontend` o `Backend`).
3. Aprueba Arquitectura → pulsa **`Desarrollar en Nodo M4 ⚡`**.
4. Tu Mac M4 crea una rama aislada (`git worktree`), ejecuta **Antigravity SDK**, corre `lint`/`build`, guarda commit en la rama y te avisa por **Telegram**.
5. Revisa el `git diff` desde el celular en **`Ver Diff y Logs`** → avanza a QA → pulsa **`Aprobar y Desplegar`** para que tu Mac M4 haga merge y push a producción.
