#!/usr/bin/env python3
"""
Motor agéntico sobre Amazon Ergo-1.0 (Amazon Bedrock Converse API).
Reutilizable tanto en el Nodo Residencial Mac M4 (ergo-m4) como en GitHub Actions (ergo-cloud).
"""

import asyncio
import json
import os
import subprocess
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

import boto3

BEDROCK_MODEL_ID = os.getenv("BEDROCK_MODEL_ID", "us.amazon.ergo-1.0")
AWS_REGION = os.getenv("AWS_REGION", "us-east-1")
MAX_TURNS = int(os.getenv("ERGO_MAX_TURNS", "20"))

# Precios de referencia Amazon Ergo-1.0 en Bedrock ($1/1M input, $3/1M output)
INPUT_PRICE_PER_M = 1.00
OUTPUT_PRICE_PER_M = 3.00

IGNORED_DIRS = {"node_modules", ".git", ".next", "dist", "build", ".venv", "__pycache__"}
BLOCKED_CMD_PATTERNS = ("git push", "serverless deploy", "sls deploy", "rm -rf /", "sudo ")

LogCallback = Callable[[str, str], Awaitable[None]]


def _safe_path(root: Path, rel_path: str) -> Path:
    candidate = (root / (rel_path or ".")).resolve()
    root_resolved = root.resolve()
    if candidate != root_resolved and root_resolved not in candidate.parents:
        raise ValueError(f"Ruta fuera del repositorio permitido: {rel_path}")
    return candidate


def _tool_list_dir(root: Path, rel_path: str = ".") -> str:
    target = _safe_path(root, rel_path)
    if not target.exists() or not target.is_dir():
        return f"Error: directorio no encontrado: {rel_path}"
    items = []
    for entry in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        if entry.name in IGNORED_DIRS:
            continue
        suffix = "/" if entry.is_dir() else ""
        items.append(f"{entry.name}{suffix}")
        if len(items) >= 120:
            items.append("... (truncado)")
            break
    return "\n".join(items) if items else "(directorio vacío)"


def _tool_search_text(root: Path, query: str, rel_path: str = ".") -> str:
    if not query or len(query) < 2:
        return "Error: query debe tener al menos 2 caracteres."
    target = _safe_path(root, rel_path)
    matches: List[str] = []
    q_lower = query.lower()

    for dirpath, dirnames, filenames in os.walk(target):
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
        for fname in filenames:
            if not fname.endswith((".js", ".jsx", ".ts", ".tsx", ".css", ".json", ".yml", ".yaml", ".md", ".py")):
                continue
            fpath = Path(dirpath) / fname
            try:
                text = fpath.read_text(encoding="utf-8", errors="ignore")
            except Exception:
                continue
            if q_lower not in text.lower():
                continue
            rel = fpath.relative_to(root)
            for idx, line in enumerate(text.splitlines(), start=1):
                if q_lower in line.lower():
                    matches.append(f"{rel}:{idx}: {line.strip()[:160]}")
                    if len(matches) >= 50:
                        return "\n".join(matches) + "\n... (truncado a 50 coincidencias)"
    return "\n".join(matches) if matches else f"Sin coincidencias para '{query}'."


def _tool_read_file(root: Path, rel_path: str, start_line: int = 1, end_line: int = 250) -> str:
    target = _safe_path(root, rel_path)
    if not target.exists() or not target.is_file():
        return f"Error: archivo no encontrado: {rel_path}"
    lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    start = max(1, int(start_line or 1))
    end = min(len(lines), int(end_line or (start + 250)))
    snippet = [f"{i}: {lines[i - 1]}" for i in range(start, end + 1)]
    header = f"Archivo {rel_path} (líneas {start}-{end} de {len(lines)}):\n"
    return header + "\n".join(snippet)[:24000]


def _tool_edit_file(root: Path, rel_path: str, target_text: str, replacement: str) -> str:
    target = _safe_path(root, rel_path)
    if not target.exists() or not target.is_file():
        return f"Error: archivo no encontrado: {rel_path}"
    content = target.read_text(encoding="utf-8")
    if target_text not in content:
        return (
            f"Error: el bloque exacto no se encontró en {rel_path}. "
            "Lee el archivo con read_file para copiar el texto exacto incluyendo espacios."
        )
    new_content = content.replace(target_text, replacement, 1)
    target.write_text(new_content, encoding="utf-8")
    return f"OK: archivo {rel_path} actualizado correctamente."


def _tool_write_file(root: Path, rel_path: str, content: str) -> str:
    target = _safe_path(root, rel_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return f"OK: archivo {rel_path} escrito ({len(content)} caracteres)."


def _tool_run_command(root: Path, command: str) -> str:
    cmd_lower = (command or "").lower()
    if any(blocked in cmd_lower for blocked in BLOCKED_CMD_PATTERNS):
        return f"Bloqueado por seguridad: el comando '{command}' no está permitido."
    try:
        proc = subprocess.run(
            command,
            shell=True,
            cwd=str(root),
            capture_output=True,
            text=True,
            timeout=120,
        )
        out = (proc.stdout or "")[-4000:]
        err = (proc.stderr or "")[-2000:]
        return f"exit_code={proc.returncode}\nSTDOUT:\n{out}\nSTDERR:\n{err}".strip()
    except subprocess.TimeoutExpired:
        return "Error: comando excedió timeout de 120s."


TOOL_CONFIG = {
    "tools": [
        {
            "toolSpec": {
                "name": "list_dir",
                "description": "Lista archivos y carpetas en una ruta relativa del repositorio.",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "path": {"type": "string", "description": "Ruta relativa (default '.')"}
                        },
                    }
                },
            }
        },
        {
            "toolSpec": {
                "name": "search_text",
                "description": "Busca texto o identificadores en los archivos de código del repositorio.",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "query": {"type": "string", "description": "Texto a buscar"},
                            "path": {"type": "string", "description": "Subcarpeta opcional (default '.')"},
                        },
                        "required": ["query"],
                    }
                },
            }
        },
        {
            "toolSpec": {
                "name": "read_file",
                "description": "Lee líneas específicas de un archivo de código.",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "path": {"type": "string"},
                            "start_line": {"type": "integer"},
                            "end_line": {"type": "integer"},
                        },
                        "required": ["path"],
                    }
                },
            }
        },
        {
            "toolSpec": {
                "name": "edit_file",
                "description": "Reemplaza un bloque exacto de texto en un archivo existente.",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "path": {"type": "string"},
                            "target": {"type": "string", "description": "Texto exacto existente a reemplazar"},
                            "replacement": {"type": "string", "description": "Nuevo contenido"},
                        },
                        "required": ["path", "target", "replacement"],
                    }
                },
            }
        },
        {
            "toolSpec": {
                "name": "write_file",
                "description": "Crea o sobrescribe un archivo completo dentro del repositorio.",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "path": {"type": "string"},
                            "content": {"type": "string"},
                        },
                        "required": ["path", "content"],
                    }
                },
            }
        },
        {
            "toolSpec": {
                "name": "run_command",
                "description": "Ejecuta un comando seguro en la raíz del repositorio (ej: npm run lint, git diff).",
                "inputSchema": {
                    "json": {
                        "type": "object",
                        "properties": {
                            "command": {"type": "string"},
                        },
                        "required": ["command"],
                    }
                },
            }
        },
    ]
}


def _execute_tool(root: Path, name: str, args: Dict[str, Any]) -> str:
    try:
        if name == "list_dir":
            return _tool_list_dir(root, args.get("path", "."))
        if name == "search_text":
            return _tool_search_text(root, args.get("query", ""), args.get("path", "."))
        if name == "read_file":
            return _tool_read_file(
                root,
                args.get("path", ""),
                args.get("start_line", 1),
                args.get("end_line", 250),
            )
        if name == "edit_file":
            return _tool_edit_file(
                root,
                args.get("path", ""),
                args.get("target", ""),
                args.get("replacement", ""),
            )
        if name == "write_file":
            return _tool_write_file(root, args.get("path", ""), args.get("content", ""))
        if name == "run_command":
            return _tool_run_command(root, args.get("command", ""))
        return f"Herramienta desconocida: {name}"
    except Exception as exc:
        return f"Error ejecutando {name}: {exc}"


async def run_ergo_bedrock_agent(
    task: Dict[str, Any],
    worktree_path: Path,
    repo_name: str,
    on_log: Optional[LogCallback] = None,
) -> Tuple[str, Dict[str, Any]]:
    """
    Ejecuta Amazon Ergo-1.0 en Bedrock con loop agéntico de herramientas sobre `worktree_path`.
    Retorna (resumen_texto, metricas_tokens_y_costo).
    """
    bedrock = boto3.client("bedrock-runtime", region_name=AWS_REGION)

    agents_md = worktree_path / "AGENTS.md"
    repo_rules = ""
    if agents_md.exists():
        repo_rules = "\n\nReglas obligatorias del repositorio (AGENTS.md):\n" + agents_md.read_text(
            encoding="utf-8"
        )[:4000]

    system_prompt = (
        f"Eres el Agente Desarrollador Senior impulsado por Amazon Ergo-1.0 operando en '{repo_name}'.\n"
        "Reglas estrictas:\n"
        "1. Usa search_text, list_dir y read_file para inspeccionar el código real antes de editar.\n"
        "2. Aplica cambios precisos y mínimos con edit_file (o write_file si es archivo nuevo).\n"
        "3. Si es Next.js/React, respeta ESLint estrictamente: escapa comillas en texto JSX (&quot;), sin imports/variables sin usar, y dependencias completas en hooks.\n"
        "4. Nunca ejecutes git push ni serverless deploy.\n"
        "5. Cuando termines y verifiques el cambio, responde con un resumen conciso en español."
        + repo_rules
    )

    user_prompt = (
        f"Proyecto: {task.get('project')} ({repo_name})\n"
        f"Tarea: {task.get('title')}\n"
        f"Detalle: {task.get('description') or 'Sin descripción adicional'}\n\n"
        "Implementa este requerimiento en el código fuente del repositorio."
    )

    messages: List[Dict[str, Any]] = [
        {"role": "user", "content": [{"text": user_prompt}]}
    ]

    total_input_tokens = 0
    total_output_tokens = 0
    final_summary = ""

    if on_log:
        await on_log(f"⚡ Iniciando Amazon Ergo-1.0 ({BEDROCK_MODEL_ID}) en {repo_name}...", "info")

    for turn in range(1, MAX_TURNS + 1):
        response = await asyncio.to_thread(
            bedrock.converse,
            modelId=BEDROCK_MODEL_ID,
            system=[{"text": system_prompt}],
            messages=messages,
            toolConfig=TOOL_CONFIG,
            inferenceConfig={"maxTokens": 8192, "temperature": 0.1},
        )

        usage = response.get("usage") or {}
        total_input_tokens += int(usage.get("inputTokens", 0))
        total_output_tokens += int(usage.get("outputTokens", 0))

        output_msg = (response.get("output") or {}).get("message") or {}
        content_blocks = output_msg.get("content") or []
        messages.append({"role": "assistant", "content": content_blocks})

        tool_uses = [b["toolUse"] for b in content_blocks if "toolUse" in b]
        text_parts = [b["text"] for b in content_blocks if "text" in b]
        if text_parts:
            final_summary = "\n".join(text_parts).strip()

        if not tool_uses or response.get("stopReason") == "end_turn":
            break

        tool_results = []
        for tu in tool_uses:
            t_name = tu["name"]
            t_id = tu["toolUseId"]
            t_input = tu.get("input") or {}
            short_arg = t_input.get("path") or t_input.get("query") or t_input.get("command") or ""

            if on_log:
                await on_log(f"🔧 [Ergo turno {turn}] {t_name}({str(short_arg)[:60]})", "info")

            result_str = await asyncio.to_thread(_execute_tool, worktree_path, t_name, t_input)
            tool_results.append(
                {
                    "toolResult": {
                        "toolUseId": t_id,
                        "content": [{"text": result_str[:16000]}],
                    }
                }
            )

        messages.append({"role": "user", "content": tool_results})

    estimated_cost = (total_input_tokens / 1_000_000) * INPUT_PRICE_PER_M + (
        total_output_tokens / 1_000_000
    ) * OUTPUT_PRICE_PER_M

    metrics = {
        "modelId": BEDROCK_MODEL_ID,
        "tokenUsage": {
            "inputTokens": total_input_tokens,
            "outputTokens": total_output_tokens,
            "totalTokens": total_input_tokens + total_output_tokens,
        },
        "estimatedCostUsd": round(estimated_cost, 6),
    }
    return final_summary, metrics
