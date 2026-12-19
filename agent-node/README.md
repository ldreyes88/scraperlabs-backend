# Modo Híbrido: Nodo Residencial Mac M4 + Amazon Ergo-1.0 Cloud (24/7)

Sistema híbrido conectado al Backlog en producción (`https://scraperlabs.com.co/admin/backlog`):
- **Antigravity (Mac M4):** Usa tu cuota de Antigravity en tu Mac M4 (\$0 extra).
- **Amazon Ergo (Mac M4):** Ejecuta Amazon Ergo-1.0 (`us.amazon.ergo-1.0` en Bedrock, >400 tok/s) en worktrees locales de tu Mac M4.
- **Amazon Ergo Cloud (24/7):** Ejecuta Amazon Ergo-1.0 en **GitHub Actions** sin necesitar tu Mac prendido, abriendo Pull Requests reales y haciendo merge tras tu aprobación.

---

## 1. Activar Producción AWS (`scraperlabs-backend`)

1. Agrega tu GitHub Personal Access Token (con permisos `repo` + `workflow`) en `scraperlabs-backend/.env`:
   ```env
   GITHUB_AGENT_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx
   GITHUB_OWNER=ldreyes88
   GITHUB_AGENT_WORKFLOW_REPO=scraperlabs-backend
   ```
2. Crea la tabla DynamoDB (si aún no existe) y despliega:
   ```bash
   cd /Users/ldreyes/Documents/Proyectos/github/scraperlabs-backend
   npm run init:agent-tasks
   npm run deploy
   ```

---

## 2. Activar Modo Cloud 24/7 (GitHub Actions + Amazon Ergo Bedrock)

1. En AWS Console → **Amazon Bedrock → Model access (`us-east-1`)**, habilita acceso a **Amazon Ergo-1.0** (`us.amazon.ergo-1.0`).
2. En GitHub → `ldreyes88/scraperlabs-backend` → **Settings → Secrets and variables → Actions**, agrega estos 4 Secrets:
   - `AWS_ACCESS_KEY_ID` (usuario IAM con `bedrock:InvokeModel`)
   - `AWS_SECRET_ACCESS_KEY`
   - `GH_AGENT_TOKEN` (PAT con permisos `repo` y `workflow` sobre `oferty-*`, `influenty-*`, `scraperlabs-*`)
   - `SCRAPERLABS_API_KEY` (la misma de `scraperlabs-backend/.env`)
3. Haz `git push` del repo `scraperlabs-backend` para publicar `.github/workflows/ergo-cloud-agent.yml`.

---

## 3. Activar Frontend en Producción (`scraperlabs-web`)

```bash
cd /Users/ldreyes/Documents/Proyectos/github/scraperlabs-web
npm run lint && npm run build
git add -A && git commit -m "feat(backlog): modo hibrido antigravity m4 y amazon ergo cloud" && git push
```

---

## 4. Encender el Nodo Residencial en tu Mac M4 (opcional para modo M4)

```bash
cd /Users/ldreyes/Documents/Proyectos/github/scraperlabs-backend/agent-node
chmod +x start-node.sh
./start-node.sh
```

Si ya tenías `.venv` creado de antes, instala `boto3`:
```bash
source .venv/bin/activate && pip install -r requirements.txt
```
