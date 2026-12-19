#!/usr/bin/env python3
"""
Nodo Residencial Antigravity (Mac M4)
-------------------------------------
Daemon saliente HTTPS 24/7 que conecta tu Mac M4 con la producción de ScraperLabs
(https://api.scraperlabs.com.co) sin abrir puertos ni usar túneles.

Flujo:
1. Envía heartbeat cada 15s para mostrar "🟢 Nodo M4 En línea" en scraperlabs.com.co/admin/backlog.
2. Consulta tareas encoladas cada 5s (GET /api/agent-tasks/node/next).
3. Al tomar una tarea de desarrollo ("develop"):
   - Crea una rama aislada + git worktree en /tmp/antigravity-worktrees/<repo>-<id>.
   - Ejecuta el agente real de Antigravity (google-antigravity SDK) en el worktree.
   - Transmite logs en vivo al backlog para seguimiento desde el celular.
   - Valida npm run lint / npm run build y captura git diff real.
   - Hace commit en la rama aislada y reporta resultado (disparando alerta Telegram).
4. Al recibir aprobación de despliegue ("deploy"):
   - Hace merge de la rama aislada hacia la rama principal y git push (si AUTO_GIT_PUSH=true).
   - Limpia el worktree y reporta estado "deployed".
"""

import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from dotenv import load_dotenv

load_dotenv()

API_URL = os.getenv("SCRAPERLABS_API_URL", "https://api.scraperlabs.com.co").rstrip("/")
API_KEY = os.getenv("SCRAPERLABS_API_KEY") or os.getenv("SCRAPERLAB_API_KEY", "")
NODE_ID = os.getenv("NODE_ID", "mac-m4")
NODE_HOST = os.getenv("NODE_HOST", "Mac M4 Residencial")
PROJECTS_BASE_DIR = Path(
    os.getenv("PROJECTS_BASE_DIR", "/Users/ldreyes/Documents/Proyectos/github")
)
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL_SECONDS", "5"))
HEARTBEAT_INTERVAL = int(os.getenv("HEARTBEAT_INTERVAL_SECONDS", "15"))
AUTO_GIT_PUSH = os.getenv("AUTO_GIT_PUSH", "true").lower() in ("1", "true", "yes")
WORKTREE_ROOT = Path("/tmp/antigravity-worktrees")

REPO_MAP = {
    ("oferty", "web"): "oferty-web",
    ("oferty", "backend"): "oferty-backend",
    ("influenty", "web"): "influenty-web",
    ("influenty", "backend"): "influenty-backend",
    ("scraperlabs", "web"): "scraperlabs-web",
    ("scraperlabs", "backend"): "scraperlabs-backend",
}


class ResidentialNodeState:
    def __init__(self) -> None:
        self.status: str = "idle"
        self.current_task_id: Optional[str] = None
        self.current_task_title: Optional[str] = None


state = ResidentialNodeState()


def api_headers() -> Dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if API_KEY:
        headers["x-api-key"] = API_KEY
    return headers


def resolve_repo_path(task: Dict[str, Any]) -> Tuple[Path, str]:
    project = (task.get("project") or "oferty").lower()
    repo_target = (task.get("repoTarget") or "").lower()

    if repo_target not in ("web", "backend"):
        # Inferir por descripción/título si no fue especificado
        text = f"{task.get('title', '')} {task.get('description', '')}".lower()
        if any(k in text for k in ("endpoint", "lambda", "dynamodb", "api", "scraper", "handler", "backend")):
            repo_target = "backend"
        else:
            repo_target = "web"

    folder_name = REPO_MAP.get((project, repo_target), f"{project}-{repo_target}")
    repo_path = PROJECTS_BASE_DIR / folder_name
    return repo_path, folder_name


def run_shell(cmd: List[str], cwd: Path, timeout: int = 300) -> Tuple[int, str, str]:
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return proc.returncode, proc.stdout.strip(), proc.stderr.strip()


def get_main_branch(repo_path: Path) -> str:
    for candidate in ("master", "main"):
        code, _, _ = run_shell(["git", "rev-parse", "--verify", candidate], cwd=repo_path)
        if code == 0:
            return candidate
    code, out, _ = run_shell(["git", "branch", "--show-current"], cwd=repo_path)
    return out if code == 0 and out else "master"


def create_isolated_worktree(repo_path: Path, branch_name: str, worktree_path: Path) -> None:
    WORKTREE_ROOT.mkdir(parents=True, exist_ok=True)
    if worktree_path.exists():
        run_shell(["git", "worktree", "remove", "--force", str(worktree_path)], cwd=repo_path)
        shutil.rmtree(worktree_path, ignore_errors=True)

    # Verificar si la rama ya existe (re-ejecución) o crearla desde HEAD
    code, _, _ = run_shell(["git", "rev-parse", "--verify", branch_name], cwd=repo_path)
    if code == 0:
        rc, _, err = run_shell(
            ["git", "worktree", "add", str(worktree_path), branch_name],
            cwd=repo_path,
        )
    else:
        rc, _, err = run_shell(
            ["git", "worktree", "add", "-b", branch_name, str(worktree_path), "HEAD"],
            cwd=repo_path,
        )

    if rc != 0:
        raise RuntimeError(f"No se pudo crear git worktree en {worktree_path}: {err}")

    # Enlazar node_modules si existe en el repo base para que lint/build funcionen instantáneamente
    base_node_modules = repo_path / "node_modules"
    wt_node_modules = worktree_path / "node_modules"
    if base_node_modules.exists() and not wt_node_modules.exists():
        os.symlink(base_node_modules, wt_node_modules)


def run_npm_checks(worktree_path: Path) -> Tuple[Optional[str], Optional[str]]:
    pkg_file = worktree_path / "package.json"
    if not pkg_file.exists():
        return None, None

    try:
        pkg = json.loads(pkg_file.read_text(encoding="utf-8"))
        scripts = pkg.get("scripts") or {}
    except Exception:
        return None, None

    lint_status = None
    build_status = None

    if "lint" in scripts:
        rc, _, err = run_shell(["npm", "run", "lint"], cwd=worktree_path, timeout=180)
        lint_status = "OK" if rc == 0 else f"ERROR: {err[:180]}"

    if "build" in scripts:
        rc, _, err = run_shell(["npm", "run", "build"], cwd=worktree_path, timeout=300)
        build_status = "OK" if rc == 0 else f"ERROR: {err[:180]}"

    return lint_status, build_status


async def post_log(client: httpx.AsyncClient, task_id: str, message: str, level: str = "info") -> None:
    print(f"[{task_id}] ({level}) {message}", flush=True)
    try:
        await client.post(
            f"{API_URL}/api/agent-tasks/{task_id}/log",
            headers=api_headers(),
            json={"message": message, "level": level},
            timeout=10.0,
        )
    except Exception as exc:
        print(f"[Log warning] {exc}", flush=True)


async def run_antigravity_agent(
    client: httpx.AsyncClient,
    task: Dict[str, Any],
    worktree_path: Path,
    repo_name: str,
) -> str:
    """Ejecuta el agente real de Antigravity (Python SDK) dentro del worktree aislado."""
    try:
        from google.antigravity import Agent, CapabilitiesConfig, LocalAgentConfig
    except ImportError as exc:
        raise RuntimeError(
            "El paquete 'google-antigravity' no está instalado. Ejecuta: pip install -r requirements.txt"
        ) from exc

    agents_md = worktree_path / "AGENTS.md"
    repo_rules = ""
    if agents_md.exists():
        repo_rules = f"\n\nReglas obligatorias del repositorio ({repo_name}/AGENTS.md):\n" + agents_md.read_text(
            encoding="utf-8"
        )[:4000]

    system_instructions = (
        f"Eres el Agente Desarrollador Senior de Antigravity operando en el repositorio '{repo_name}'.\n"
        f"Tu directorio de trabajo actual es: {worktree_path}\n"
        "Reglas estrictas:\n"
        "1. Trabaja ÚNICAMENTE dentro de este directorio de trabajo.\n"
        "2. Explora el código real, aplica cambios limpios y mínimos que cumplan exactamente el requerimiento.\n"
        "3. NO hagas git push ni modifiques otras carpetas fuera del worktree.\n"
        "4. Si el proyecto tiene ESLint/Next.js, respeta las reglas de JSX (escapa comillas, sin imports sin usar, dependencias completas en hooks).\n"
        "5. Al finalizar, entrega un resumen claro y breve en español de qué archivos modificaste y por qué."
        + repo_rules
    )

    prompt = (
        f"Proyecto: {task.get('project')} ({repo_name})\n"
        f"Título de la tarea: {task.get('title')}\n"
        f"Descripción / Contexto: {task.get('description') or 'Sin descripción adicional'}\n\n"
        "Por favor implementa este cambio en el código fuente, verifica que no rompa sintaxis ni linter, "
        "y resume brevemente los cambios realizados."
    )

    config = LocalAgentConfig(
        system_instructions=system_instructions,
        capabilities=CapabilitiesConfig(),
    )

    original_cwd = os.getcwd()
    summary_chunks: List[str] = []

    try:
        os.chdir(worktree_path)
        await post_log(client, task["taskId"], f"🤖 Iniciando agente Antigravity en {repo_name}...")

        async with Agent(config) as agent:
            response = await agent.chat(prompt)

            async def stream_tool_calls() -> None:
                try:
                    if hasattr(response, "tool_calls"):
                        async for call in response.tool_calls:
                            tool_name = getattr(call, "name", "tool")
                            await post_log(client, task["taskId"], f"🔧 Antigravity ejecutando: {tool_name}")
                except Exception:
                    pass

            async def stream_tokens() -> None:
                async for token in response:
                    summary_chunks.append(str(token))

            await asyncio.gather(stream_tokens(), stream_tool_calls())
    finally:
        os.chdir(original_cwd)

    return "".join(summary_chunks).strip()


async def handle_develop(client: httpx.AsyncClient, task: Dict[str, Any]) -> None:
    task_id = task["taskId"]
    repo_path, repo_name = resolve_repo_path(task)

    if not repo_path.exists():
        raise RuntimeError(f"Repositorio local no encontrado: {repo_path}")

    short_id = re.sub(r"[^a-zA-Z0-9]", "", task_id)[-8:].lower()
    branch_name = (task.get("artifacts") or {}).get("branch") or f"feat/{task.get('project', 'app')}-{short_id}"
    worktree_path = WORKTREE_ROOT / f"{repo_name}-{short_id}"

    await post_log(client, task_id, f"🌿 Preparando worktree aislado ({branch_name}) en {repo_name}...")
    create_isolated_worktree(repo_path, branch_name, worktree_path)

    # Elegir motor de ejecución según la tarea (híbrido: Antigravity SDK vs Amazon Ergo-1.0 Bedrock)
    engine = task.get("executionEngine") or "antigravity-m4"
    token_usage = None
    estimated_cost_usd = None

    if engine == "ergo-m4":
        from ergo_agent import run_ergo_bedrock_agent

        async def log_cb(msg: str, level: str = "info") -> None:
            await post_log(client, task_id, msg, level)

        agent_summary, metrics = await run_ergo_bedrock_agent(task, worktree_path, repo_name, on_log=log_cb)
        token_usage = metrics.get("tokenUsage")
        estimated_cost_usd = metrics.get("estimatedCostUsd")
    else:
        agent_summary = await run_antigravity_agent(client, task, worktree_path, repo_name)

    # Verificar cambios git
    _, status_out, _ = run_shell(["git", "status", "--porcelain"], cwd=worktree_path)
    changed_files = [
        line[3:].strip()
        for line in status_out.splitlines()
        if line.strip() and not line.strip().endswith("node_modules")
    ]

    if not changed_files:
        await post_log(client, task_id, "⚠️ Antigravity finalizó sin modificar archivos.", level="error")
        await client.post(
            f"{API_URL}/api/agent-tasks/{task_id}/report",
            headers=api_headers(),
            json={
                "success": False,
                "action": "develop",
                "branch": branch_name,
                "nodeId": NODE_ID,
                "errorMessage": agent_summary[:400] or "No se detectaron cambios en el repositorio.",
            },
            timeout=15.0,
        )
        return

    # Validación lint & build
    await post_log(client, task_id, f"🧪 Ejecutando verificaciones (lint/build) en {repo_name}...")
    lint_status, build_status = run_npm_checks(worktree_path)

    # Capturar git diff completo (staged + unstaged)
    run_shell(["git", "add", "--"] + changed_files, cwd=worktree_path)
    _, diff_out, _ = run_shell(["git", "diff", "--cached"], cwd=worktree_path)
    if not diff_out:
        _, diff_out, _ = run_shell(["git", "diff", "--stat"], cwd=worktree_path)

    # Commit local en la rama aislada (sin tocar master/main todavía)
    commit_msg = f"feat({task.get('project', 'app')}): {task.get('title', task_id)[:72]}"
    run_shell(["git", "commit", "-m", commit_msg], cwd=worktree_path)

    await post_log(
        client,
        task_id,
        f"✅ Commit guardado en rama {branch_name} ({len(changed_files)} archivo(s)).",
        level="success",
    )

    clean_summary = (agent_summary or f"Modificados {len(changed_files)} archivos en {repo_name}.")[:1200]
    await client.post(
        f"{API_URL}/api/agent-tasks/{task_id}/report",
        headers=api_headers(),
        json={
            "success": True,
            "action": "develop",
            "nodeId": NODE_ID,
            "branch": branch_name,
            "diff": diff_out[:12000],
            "summary": clean_summary,
            "changedFiles": changed_files,
            "lintStatus": lint_status or "N/A",
            "buildStatus": build_status or "N/A",
            "tokenUsage": token_usage,
            "estimatedCostUsd": estimated_cost_usd,
        },
        timeout=20.0,
    )


async def handle_deploy(client: httpx.AsyncClient, task: Dict[str, Any]) -> None:
    task_id = task["taskId"]
    repo_path, repo_name = resolve_repo_path(task)
    branch_name = (task.get("artifacts") or {}).get("branch")

    if not branch_name:
        raise RuntimeError("La tarea no tiene rama asociada para desplegar.")

    main_branch = get_main_branch(repo_path)
    await post_log(client, task_id, f"🚀 Integrando rama {branch_name} en {main_branch} ({repo_name})...")

    # Limpiar worktree temporal antes del merge
    short_id = re.sub(r"[^a-zA-Z0-9]", "", task_id)[-8:].lower()
    worktree_path = WORKTREE_ROOT / f"{repo_name}-{short_id}"
    if worktree_path.exists():
        wt_nm = worktree_path / "node_modules"
        if wt_nm.is_symlink():
            wt_nm.unlink()
        run_shell(["git", "worktree", "remove", "--force", str(worktree_path)], cwd=repo_path)

    rc, _, err = run_shell(["git", "checkout", main_branch], cwd=repo_path)
    if rc != 0:
        raise RuntimeError(f"No se pudo cambiar a {main_branch}: {err}")

    rc, _, err = run_shell(
        ["git", "merge", "--no-ff", branch_name, "-m", f"Merge {branch_name} (aprobado desde Backlog)"],
        cwd=repo_path,
    )
    if rc != 0:
        run_shell(["git", "merge", "--abort"], cwd=repo_path)
        raise RuntimeError(f"Conflicto de merge al integrar {branch_name} en {main_branch}: {err}")

    if AUTO_GIT_PUSH:
        await post_log(client, task_id, f"⬆️ Haciendo git push origin {main_branch}...")
        rc, _, err = run_shell(["git", "push", "origin", main_branch], cwd=repo_path, timeout=120)
        if rc != 0:
            raise RuntimeError(f"Error en git push origin {main_branch}: {err}")

    await post_log(client, task_id, f"✅ Despliegue completado en {repo_name} ({main_branch}).", level="success")

    await client.post(
        f"{API_URL}/api/agent-tasks/{task_id}/report",
        headers=api_headers(),
        json={
            "success": True,
            "action": "deploy",
            "nodeId": NODE_ID,
            "branch": main_branch,
            "summary": f"Rama {branch_name} integrada en {main_branch}"
            + (" y enviada a origin." if AUTO_GIT_PUSH else " (push local pendiente)."),
        },
        timeout=20.0,
    )


async def heartbeat_loop(client: httpx.AsyncClient) -> None:
    while True:
        try:
            await client.post(
                f"{API_URL}/api/agent-tasks/node/heartbeat",
                headers=api_headers(),
                json={
                    "nodeId": NODE_ID,
                    "host": NODE_HOST,
                    "engine": "google-antigravity-sdk",
                    "status": state.status,
                    "currentTaskId": state.current_task_id,
                    "currentTaskTitle": state.current_task_title,
                    "projects": ["oferty", "influenty", "scraperlabs"],
                    "version": "1.0.0",
                },
                timeout=10.0,
            )
        except Exception as exc:
            print(f"[Heartbeat warning] {exc}", flush=True)
        await asyncio.sleep(HEARTBEAT_INTERVAL)


async def polling_loop(client: httpx.AsyncClient) -> None:
    print(f"🟢 Nodo Residencial '{NODE_ID}' ({NODE_HOST}) conectado a {API_URL}", flush=True)
    print(f"📂 Repositorios base: {PROJECTS_BASE_DIR}", flush=True)

    while True:
        try:
            res = await client.get(
                f"{API_URL}/api/agent-tasks/node/next",
                headers=api_headers(),
                params={
                    "projects": "oferty,influenty,scraperlabs",
                    "engines": "antigravity-m4,ergo-m4",
                },
                timeout=15.0,
            )
            if res.status_code == 200:
                payload = res.json()
                task = payload.get("data")
                if task and task.get("taskId"):
                    task_id = task["taskId"]
                    action = task.get("requestedAction") or "develop"

                    claim_res = await client.post(
                        f"{API_URL}/api/agent-tasks/{task_id}/claim",
                        headers=api_headers(),
                        json={"nodeId": NODE_ID},
                        timeout=15.0,
                    )
                    if claim_res.status_code == 200:
                        state.status = "busy"
                        state.current_task_id = task_id
                        state.current_task_title = task.get("title")
                        try:
                            if action == "deploy":
                                await handle_deploy(client, task)
                            else:
                                await handle_develop(client, task)
                        except Exception as exc:
                            traceback.print_exc()
                            await post_log(client, task_id, f"❌ Error: {exc}", level="error")
                            await client.post(
                                f"{API_URL}/api/agent-tasks/{task_id}/report",
                                headers=api_headers(),
                                json={
                                    "success": False,
                                    "action": action,
                                    "nodeId": NODE_ID,
                                    "errorMessage": str(exc)[:600],
                                },
                                timeout=15.0,
                            )
                        finally:
                            state.status = "idle"
                            state.current_task_id = None
                            state.current_task_title = None
            elif res.status_code == 401:
                print("❌ Error 401: revisa SCRAPERLABS_API_KEY en agent-node/.env", flush=True)
        except Exception as exc:
            print(f"[Polling warning] {exc}", flush=True)

        await asyncio.sleep(POLL_INTERVAL)


async def main() -> None:
    if not API_KEY:
        print("⚠️  ADVERTENCIA: SCRAPERLABS_API_KEY está vacía. Configúrala en agent-node/.env", flush=True)

    async with httpx.AsyncClient() as client:
        await asyncio.gather(
            heartbeat_loop(client),
            polling_loop(client),
        )


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n👋 Nodo Residencial Antigravity detenido.", flush=True)
        sys.exit(0)
