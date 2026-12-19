#!/usr/bin/env python3
"""
Runner 100% Cloud para GitHub Actions + Amazon Ergo-1.0 (Bedrock).
Opera cuando el usuario selecciona el motor "Amazon Ergo (Cloud 24/7)" en scraperlabs.com.co/admin/backlog,
sin necesidad de tener encendido el Mac M4.
"""

import asyncio
import json
import os
import re
import subprocess
import sys
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from ergo_agent import run_ergo_bedrock_agent

API_URL = os.getenv("SCRAPERLABS_API_URL", "https://api.scraperlabs.com.co").rstrip("/")
API_KEY = os.getenv("SCRAPERLABS_API_KEY", "")
GH_TOKEN = os.getenv("GH_AGENT_TOKEN", "")
GITHUB_OWNER = os.getenv("GITHUB_OWNER", "ldreyes88")
TASK_ID = os.getenv("TASK_ID", "")
ACTION = os.getenv("TASK_ACTION", "develop")
TARGET_REPO_DIR = Path(os.getenv("TARGET_REPO_DIR", "./target-repo")).resolve()
TARGET_REPO_NAME = os.getenv("TARGET_REPO_NAME", "oferty-web")
NODE_ID = "github-ergo-cloud"


def api_headers() -> Dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if API_KEY:
        headers["x-api-key"] = API_KEY
    return headers


def run_shell(cmd: List[str], cwd: Path, timeout: int = 300) -> Tuple[int, str, str]:
    proc = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, timeout=timeout)
    return proc.returncode, proc.stdout.strip(), proc.stderr.strip()


async def post_log(client: httpx.AsyncClient, task_id: str, message: str, level: str = "info") -> None:
    print(f"[CloudRunner:{task_id}] ({level}) {message}", flush=True)
    try:
        await client.post(
            f"{API_URL}/api/agent-tasks/{task_id}/log",
            headers=api_headers(),
            json={"message": message, "level": level},
            timeout=10.0,
        )
    except Exception:
        pass


async def create_or_get_pr(
    client: httpx.AsyncClient,
    repo_name: str,
    branch_name: str,
    base_branch: str,
    title: str,
    body: str,
) -> Optional[str]:
    if not GH_TOKEN:
        return None
    gh_headers = {
        "Authorization": f"Bearer {GH_TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    url = f"https://api.github.com/repos/{GITHUB_OWNER}/{repo_name}/pulls"
    res = await client.post(
        url,
        headers=gh_headers,
        json={"title": title, "head": branch_name, "base": base_branch, "body": body},
        timeout=15.0,
    )
    if res.status_code in (200, 201):
        return res.json().get("html_url")

    # Si ya existe PR para esa rama, recuperarlo
    list_res = await client.get(
        url,
        headers=gh_headers,
        params={"head": f"{GITHUB_OWNER}:{branch_name}", "state": "open"},
        timeout=15.0,
    )
    if list_res.status_code == 200:
        prs = list_res.json()
        if isinstance(prs, list) and prs:
            return prs[0].get("html_url")
    return None


def get_base_branch(repo_path: Path) -> str:
    for candidate in ("master", "main"):
        code, _, _ = run_shell(["git", "rev-parse", "--verify", f"origin/{candidate}"], cwd=repo_path)
        if code == 0:
            return candidate
    code, out, _ = run_shell(["git", "branch", "--show-current"], cwd=repo_path)
    return out if code == 0 and out else "master"


def run_npm_checks(repo_path: Path) -> Tuple[Optional[str], Optional[str]]:
    pkg_file = repo_path / "package.json"
    if not pkg_file.exists():
        return None, None
    try:
        pkg = json.loads(pkg_file.read_text(encoding="utf-8"))
        scripts = pkg.get("scripts") or {}
    except Exception:
        return None, None

    if "lint" not in scripts and "build" not in scripts:
        return None, None

    if not (repo_path / "node_modules").exists():
        run_shell(["npm", "ci", "--no-audit", "--no-fund"], cwd=repo_path, timeout=300)

    lint_status = None
    build_status = None
    if "lint" in scripts:
        rc, _, err = run_shell(["npm", "run", "lint"], cwd=repo_path, timeout=180)
        lint_status = "OK" if rc == 0 else f"ERROR: {err[:180]}"
    if "build" in scripts:
        rc, _, err = run_shell(["npm", "run", "build"], cwd=repo_path, timeout=300)
        build_status = "OK" if rc == 0 else f"ERROR: {err[:180]}"
    return lint_status, build_status


async def execute_develop(client: httpx.AsyncClient, task: Dict[str, Any]) -> None:
    task_id = task["taskId"]
    base_branch = get_base_branch(TARGET_REPO_DIR)
    short_id = re.sub(r"[^a-zA-Z0-9]", "", task_id)[-8:].lower()
    branch_name = (task.get("artifacts") or {}).get("branch") or f"feat/{task.get('project', 'app')}-{short_id}"

    # Crear o retomar rama feature
    rc_remote, _, _ = run_shell(["git", "ls-remote", "--exit-code", "--heads", "origin", branch_name], cwd=TARGET_REPO_DIR)
    if rc_remote == 0:
        run_shell(["git", "fetch", "origin", branch_name], cwd=TARGET_REPO_DIR)
        run_shell(["git", "checkout", "-B", branch_name, f"origin/{branch_name}"], cwd=TARGET_REPO_DIR)
    else:
        run_shell(["git", "checkout", "-B", branch_name], cwd=TARGET_REPO_DIR)

    async def log_cb(msg: str, level: str = "info") -> None:
        await post_log(client, task_id, msg, level)

    agent_summary, metrics = await run_ergo_bedrock_agent(task, TARGET_REPO_DIR, TARGET_REPO_NAME, on_log=log_cb)

    _, status_out, _ = run_shell(["git", "status", "--porcelain"], cwd=TARGET_REPO_DIR)
    changed_files = [line[3:].strip() for line in status_out.splitlines() if line.strip()]

    if not changed_files:
        raise RuntimeError(agent_summary[:400] or "Amazon Ergo finalizó sin modificar archivos.")

    await post_log(client, task_id, f"🧪 Ejecutando lint/build en {TARGET_REPO_NAME} (Cloud)...")
    lint_status, build_status = run_npm_checks(TARGET_REPO_DIR)

    run_shell(["git", "add", "--"] + changed_files, cwd=TARGET_REPO_DIR)
    _, diff_out, _ = run_shell(["git", "diff", "--cached"], cwd=TARGET_REPO_DIR)

    commit_msg = f"feat({task.get('project', 'app')}): {task.get('title', task_id)[:72]}"
    run_shell(["git", "commit", "-m", commit_msg], cwd=TARGET_REPO_DIR)

    await post_log(client, task_id, f"⬆️ Subiendo rama {branch_name} a GitHub...")
    rc_push, _, err_push = run_shell(["git", "push", "-u", "origin", branch_name], cwd=TARGET_REPO_DIR, timeout=120)
    if rc_push != 0:
        raise RuntimeError(f"Error al subir rama {branch_name}: {err_push}")

    pr_body = (
        f"### Tarea del Backlog: `{task_id}`\n\n"
        f"- **Motor:** Amazon Ergo-1.0 (Bedrock Cloud)\n"
        f"- **Lint:** `{lint_status or 'N/A'}`\n"
        f"- **Build:** `{build_status or 'N/A'}`\n"
        f"- **Costo estimado:** `${metrics.get('estimatedCostUsd', 0):.4f} USD`\n\n"
        f"#### Resumen\n{agent_summary[:1500]}"
    )
    pr_url = await create_or_get_pr(
        client,
        TARGET_REPO_NAME,
        branch_name,
        base_branch,
        commit_msg,
        pr_body,
    )

    await post_log(client, task_id, f"✅ Pull Request creado: {pr_url or branch_name}", level="success")

    await client.post(
        f"{API_URL}/api/agent-tasks/{task_id}/report",
        headers=api_headers(),
        json={
            "success": True,
            "action": "develop",
            "nodeId": NODE_ID,
            "branch": branch_name,
            "diff": diff_out[:12000],
            "summary": (agent_summary or f"Modificados {len(changed_files)} archivos.")[:1200],
            "changedFiles": changed_files,
            "lintStatus": lint_status or "N/A",
            "buildStatus": build_status or "N/A",
            "prUrl": pr_url,
            "tokenUsage": metrics.get("tokenUsage"),
            "estimatedCostUsd": metrics.get("estimatedCostUsd"),
        },
        timeout=20.0,
    )


async def execute_deploy(client: httpx.AsyncClient, task: Dict[str, Any]) -> None:
    task_id = task["taskId"]
    branch_name = (task.get("artifacts") or {}).get("branch")
    if not branch_name:
        raise RuntimeError("La tarea no tiene rama asociada para desplegar.")

    base_branch = get_base_branch(TARGET_REPO_DIR)
    await post_log(client, task_id, f"🚀 Integrando rama {branch_name} en {base_branch} ({TARGET_REPO_NAME})...")

    run_shell(["git", "fetch", "origin", branch_name], cwd=TARGET_REPO_DIR)
    rc, _, err = run_shell(["git", "checkout", base_branch], cwd=TARGET_REPO_DIR)
    if rc != 0:
        raise RuntimeError(f"No se pudo cambiar a {base_branch}: {err}")

    rc, _, err = run_shell(
        ["git", "merge", "--no-ff", f"origin/{branch_name}", "-m", f"Merge {branch_name} (aprobado desde Backlog)"],
        cwd=TARGET_REPO_DIR,
    )
    if rc != 0:
        run_shell(["git", "merge", "--abort"], cwd=TARGET_REPO_DIR)
        raise RuntimeError(f"Conflicto de merge al integrar {branch_name}: {err}")

    rc, _, err = run_shell(["git", "push", "origin", base_branch], cwd=TARGET_REPO_DIR, timeout=120)
    if rc != 0:
        raise RuntimeError(f"Error en git push origin {base_branch}: {err}")

    await post_log(client, task_id, f"✅ Rama integrada y enviada a {base_branch} (deploy automático activo).", level="success")

    await client.post(
        f"{API_URL}/api/agent-tasks/{task_id}/report",
        headers=api_headers(),
        json={
            "success": True,
            "action": "deploy",
            "nodeId": NODE_ID,
            "branch": base_branch,
            "summary": f"Rama {branch_name} integrada en {base_branch} vía GitHub Actions (Amazon Ergo Cloud).",
        },
        timeout=20.0,
    )


async def main() -> None:
    if not TASK_ID:
        print("Error: TASK_ID es obligatorio.", file=sys.stderr)
        sys.exit(1)

    async with httpx.AsyncClient() as client:
        res = await client.get(
            f"{API_URL}/api/agent-tasks/{TASK_ID}",
            headers=api_headers(),
            timeout=15.0,
        )
        res.raise_for_status()
        task = res.json().get("data")
        if not task:
            raise RuntimeError(f"Tarea {TASK_ID} no encontrada en {API_URL}")

        await client.post(
            f"{API_URL}/api/agent-tasks/{TASK_ID}/claim",
            headers=api_headers(),
            json={"nodeId": NODE_ID},
            timeout=15.0,
        )

        try:
            if ACTION == "deploy":
                await execute_deploy(client, task)
            else:
                await execute_develop(client, task)
        except Exception as exc:
            traceback.print_exc()
            await post_log(client, TASK_ID, f"❌ Error Cloud Runner: {exc}", level="error")
            await client.post(
                f"{API_URL}/api/agent-tasks/{TASK_ID}/report",
                headers=api_headers(),
                json={
                    "success": False,
                    "action": ACTION,
                    "nodeId": NODE_ID,
                    "errorMessage": str(exc)[:600],
                },
                timeout=15.0,
            )
            sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
