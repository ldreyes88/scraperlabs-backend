const axios = require('axios');
const AgentTaskRepository = require('../repositories/AgentTaskRepository');

// Flujo de etapas:
// ideation (PO) -> architecture (Arquitecto) -> [Aprobación Humana 1]
// -> coding (Híbrido: Antigravity M4 | Amazon Ergo M4 | Amazon Ergo Cloud GitHub Actions)
// -> testing (QA) -> ready_for_prod -> [Aprobación Humana 2 -> deploy] -> deployed

const VALID_ENGINES = ['antigravity-m4', 'ergo-m4', 'ergo-cloud'];

async function sendTelegramNotice(text) {
  const token = process.env.TELEGRAM_NOTICE_TOKEN;
  const chatId = process.env.TELEGRAM_NOTICE_CHAT_ID;
  if (!token || !chatId) return;

  try {
    await axios.post(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      },
      { timeout: 6000 }
    );
  } catch (err) {
    console.warn(`[AgentTasks Telegram] No se pudo enviar notificación: ${err.message}`);
  }
}

function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function dispatchGithubErgoWorkflow(task, action = 'develop') {
  const token = process.env.GITHUB_AGENT_TOKEN;
  const owner = process.env.GITHUB_OWNER || 'ldreyes88';
  const workflowRepo = process.env.GITHUB_AGENT_WORKFLOW_REPO || 'scraperlabs-backend';
  const workflowFile = process.env.GITHUB_AGENT_WORKFLOW_FILE || 'ergo-cloud-agent.yml';
  const ref = process.env.GITHUB_AGENT_WORKFLOW_REF || 'master';

  if (!token) {
    throw new Error(
      'Falta configurar GITHUB_AGENT_TOKEN en scraperlabs-backend para ejecutar Amazon Ergo Cloud (GitHub Actions).'
    );
  }

  const url = `https://api.github.com/repos/${owner}/${workflowRepo}/actions/workflows/${workflowFile}/dispatches`;
  await axios.post(
    url,
    {
      ref,
      inputs: {
        task_id: task.taskId,
        action: String(action),
        project: task.project || 'oferty',
        repo_target: task.repoTarget || 'web'
      }
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      timeout: 12000
    }
  );
}

exports.getAllTasks = async (req, res, next) => {
  try {
    const { project, status } = req.query;
    let tasks = await AgentTaskRepository.getAll();
    const nodes = await AgentTaskRepository.getAllNodes();

    if (project && project !== 'all') {
      tasks = tasks.filter((t) => t.project === project);
    }
    if (status) {
      tasks = tasks.filter((t) => t.status === status);
    }

    res.json({
      success: true,
      data: tasks,
      nodes,
      cloudConfigured: Boolean(process.env.GITHUB_AGENT_TOKEN),
      total: tasks.length
    });
  } catch (error) {
    next(error);
  }
};

exports.getNodeStatus = async (req, res, next) => {
  try {
    const nodes = await AgentTaskRepository.getAllNodes();
    res.json({
      success: true,
      data: nodes,
      primaryNode: nodes[0] || null,
      cloudConfigured: Boolean(process.env.GITHUB_AGENT_TOKEN)
    });
  } catch (error) {
    next(error);
  }
};

exports.nodeHeartbeat = async (req, res, next) => {
  try {
    const node = await AgentTaskRepository.upsertNodeHeartbeat(req.body || {});
    res.json({
      success: true,
      data: node
    });
  } catch (error) {
    next(error);
  }
};

exports.getNextQueuedTask = async (req, res, next) => {
  try {
    const projectsParam = req.query.projects;
    const enginesParam = req.query.engines;
    const projects = projectsParam
      ? String(projectsParam)
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
      : [];
    const engines = enginesParam
      ? String(enginesParam)
          .split(',')
          .map((e) => e.trim())
          .filter(Boolean)
      : ['antigravity-m4', 'ergo-m4'];

    const nextTask = await AgentTaskRepository.getNextQueuedTask(projects, engines);
    res.json({
      success: true,
      data: nextTask
    });
  } catch (error) {
    next(error);
  }
};

exports.getTaskById = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const task = await AgentTaskRepository.getById(taskId);
    if (!task) {
      return res.status(404).json({
        success: false,
        message: 'Tarea no encontrada'
      });
    }
    res.json({
      success: true,
      data: task
    });
  } catch (error) {
    next(error);
  }
};

exports.createTask = async (req, res, next) => {
  try {
    const { title, project, description, priority, repoTarget, executionEngine } = req.body;
    if (!title || !String(title).trim()) {
      return res.status(400).json({
        success: false,
        message: 'El título de la tarea es obligatorio'
      });
    }

    const engine = VALID_ENGINES.includes(executionEngine) ? executionEngine : 'antigravity-m4';

    const task = await AgentTaskRepository.create({
      title: String(title).trim(),
      project: project || 'oferty',
      repoTarget: repoTarget || 'web',
      executionEngine: engine,
      description: description ? String(description).trim() : '',
      priority: priority || 'medium',
      status: 'ideation',
      currentAgent: 'po_agent'
    });

    res.status(201).json({
      success: true,
      data: task,
      message: 'Tarea creada exitosamente en el backlog'
    });
  } catch (error) {
    next(error);
  }
};

exports.updateTask = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const task = await AgentTaskRepository.update(taskId, req.body);
    res.json({
      success: true,
      data: task,
      message: 'Tarea actualizada exitosamente'
    });
  } catch (error) {
    next(error);
  }
};

exports.queueTaskExecution = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const { action = 'develop', executionEngine } = req.body || {};
    const task = await AgentTaskRepository.getById(taskId);

    if (!task) {
      return res.status(404).json({
        success: false,
        message: 'Tarea no encontrada'
      });
    }

    if (task.executionStatus === 'running') {
      return res.status(409).json({
        success: false,
        message: 'Esta tarea ya se está ejecutando'
      });
    }

    const targetEngine = VALID_ENGINES.includes(executionEngine)
      ? executionEngine
      : task.executionEngine || 'antigravity-m4';

    const targetLabel =
      targetEngine === 'ergo-cloud'
        ? 'Amazon Ergo Cloud (GitHub Actions)'
        : targetEngine === 'ergo-m4'
        ? 'Amazon Ergo en Nodo Mac M4'
        : 'Antigravity en Nodo Mac M4';

    const updated = await AgentTaskRepository.update(taskId, {
      executionEngine: targetEngine,
      executionStatus: 'queued',
      requestedAction: action,
      lastError: null,
      executionLogs: [
        {
          timestamp: new Date().toISOString(),
          level: 'info',
          message: `Orden '${action}' encolada para ${targetLabel}`
        }
      ],
      actionNote: `Encolada acción '${action}' (${targetLabel})`
    });

    // Si el motor es 100% Nube (ergo-cloud), disparar GitHub Actions inmediatamente
    if (targetEngine === 'ergo-cloud') {
      try {
        await dispatchGithubErgoWorkflow(updated, action);
        await AgentTaskRepository.appendLog(
          taskId,
          '☁️ Workflow de GitHub Actions disparado con Amazon Ergo-1.0 (Bedrock).',
          'info'
        );
      } catch (dispatchError) {
        await AgentTaskRepository.update(taskId, {
          executionStatus: 'failed',
          requestedAction: null,
          lastError: dispatchError.message,
          actionNote: 'Error al disparar GitHub Actions (Ergo Cloud)'
        });
        return res.status(502).json({
          success: false,
          message: dispatchError.message
        });
      }
    }

    res.json({
      success: true,
      data: updated,
      message: `Tarea encolada para ${targetLabel}`
    });
  } catch (error) {
    next(error);
  }
};

exports.claimTask = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const { nodeId = 'mac-m4' } = req.body || {};
    const claimed = await AgentTaskRepository.claimTask(taskId, nodeId);

    if (!claimed) {
      return res.status(409).json({
        success: false,
        message: 'La tarea ya fue tomada o no está en cola'
      });
    }

    res.json({
      success: true,
      data: claimed
    });
  } catch (error) {
    next(error);
  }
};

exports.appendTaskLog = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const { message, level = 'info' } = req.body || {};
    if (!message) {
      return res.status(400).json({ success: false, message: 'message es obligatorio' });
    }

    const updated = await AgentTaskRepository.appendLog(taskId, message, level);
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Tarea no encontrada' });
    }

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

exports.reportTaskResult = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const {
      success = true,
      action = 'develop',
      branch,
      diff,
      summary,
      changedFiles,
      lintStatus,
      buildStatus,
      prUrl,
      tokenUsage,
      estimatedCostUsd,
      errorMessage,
      nodeId = 'mac-m4'
    } = req.body || {};

    const task = await AgentTaskRepository.getById(taskId);
    if (!task) {
      return res.status(404).json({
        success: false,
        message: 'Tarea no encontrada'
      });
    }

    const nextArtifacts = {
      ...(task.artifacts || {}),
      ...(branch ? { branch } : {}),
      ...(diff ? { diff: String(diff).slice(0, 12000) } : {}),
      ...(summary ? { summary: String(summary).slice(0, 1500) } : {}),
      ...(Array.isArray(changedFiles) ? { changedFiles } : {}),
      ...(lintStatus ? { lintStatus } : {}),
      ...(buildStatus ? { buildStatus } : {}),
      ...(prUrl ? { prUrl } : {}),
      ...(tokenUsage ? { tokenUsage } : {}),
      ...(estimatedCostUsd !== undefined && estimatedCostUsd !== null
        ? { estimatedCostUsd: Number(estimatedCostUsd) }
        : {})
    };

    let nextStatus = task.status;
    let nextAgent = task.currentAgent;
    if (success && action === 'deploy') {
      nextStatus = 'deployed';
      nextAgent = 'release_agent';
    }

    const updated = await AgentTaskRepository.update(taskId, {
      status: nextStatus,
      currentAgent: nextAgent,
      executionStatus: success ? 'completed' : 'failed',
      requestedAction: null,
      assignedNodeId: nodeId,
      lastError: success ? null : (errorMessage || 'Error en ejecución del agente'),
      artifacts: nextArtifacts,
      actionNote: success
        ? `${nodeId} completó '${action}' exitosamente`
        : `${nodeId} reportó fallo en '${action}'`,
      note: success ? (summary || '') : (errorMessage || '')
    });

    // Notificar por Telegram
    const icon = success ? (action === 'deploy' ? '🚀' : '✅') : '❌';
    const actionLabel = action === 'deploy' ? 'Despliegue a Producción' : 'Desarrollo completado';
    const engineLabel =
      task.executionEngine === 'ergo-cloud'
        ? 'Amazon Ergo Cloud'
        : task.executionEngine === 'ergo-m4'
        ? 'Amazon Ergo (Mac M4)'
        : 'Antigravity (Mac M4)';
    const filesInfo =
      Array.isArray(changedFiles) && changedFiles.length > 0
        ? `\n📁 Archivos: ${escapeHtml(changedFiles.slice(0, 5).join(', '))}`
        : '';
    const branchInfo = branch ? `\n🌿 Rama: <code>${escapeHtml(branch)}</code>` : '';
    const costInfo =
      estimatedCostUsd !== undefined && estimatedCostUsd !== null
        ? `\n💰 Costo est.: $${Number(estimatedCostUsd).toFixed(4)} USD`
        : '';
    const prInfo = prUrl ? `\n🔀 PR: ${escapeHtml(prUrl)}` : '';
    const detailInfo = success
      ? `\n📝 ${escapeHtml(summary || 'Cambios listos para revisión en QA.')}`
      : `\n⚠️ Error: ${escapeHtml(errorMessage || 'Revisar logs en el backlog.')}`;

    await sendTelegramNotice(
      `${icon} <b>${escapeHtml(engineLabel)} — ${actionLabel}</b>\n` +
        `🏷️ Proyecto: <b>${escapeHtml((task.project || '').toUpperCase())}</b>\n` +
        `📌 Tarea: ${escapeHtml(task.title)}` +
        branchInfo +
        filesInfo +
        costInfo +
        prInfo +
        detailInfo +
        `\n\n🔗 https://scraperlabs.com.co/admin/backlog`
    );

    res.json({
      success: true,
      data: updated,
      message: success ? 'Resultado reportado exitosamente' : 'Error registrado en la tarea'
    });
  } catch (error) {
    next(error);
  }
};

exports.advanceTaskStage = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const { approved = true, actionNote, artifactData, skipNodeDeploy = false } = req.body || {};
    const task = await AgentTaskRepository.getById(taskId);

    if (!task) {
      return res.status(404).json({
        success: false,
        message: 'Tarea no encontrada'
      });
    }

    let nextStatus = task.status;
    let nextAgent = task.currentAgent;
    let executionStatus = task.executionStatus || 'idle';
    let requestedAction = task.requestedAction || null;
    const approvals = { ...(task.approvals || {}) };
    let artifacts = { ...(task.artifacts || {}) };

    if (artifactData) {
      artifacts = { ...artifacts, ...artifactData };
    }

    switch (task.status) {
      case 'ideation':
        nextStatus = 'architecture';
        nextAgent = 'arch_agent';
        break;

      case 'architecture':
        if (approved) {
          approvals.architectureApproved = true;
          nextStatus = 'coding';
          nextAgent = 'dev_agent';
          executionStatus = 'idle';
          requestedAction = null;
        } else {
          return res.status(400).json({
            success: false,
            message: 'Se requiere aprobación de arquitectura para avanzar al desarrollo'
          });
        }
        break;

      case 'coding': {
        const hasCodeArtifact = Boolean(artifacts.diff || artifacts.branch || artifacts.summary);
        if (!hasCodeArtifact) {
          return res.status(400).json({
            success: false,
            message:
              'Espera a que el agente (Mac M4 o Ergo Cloud) termine de programar y registre los cambios antes de pasar a QA.'
          });
        }
        nextStatus = 'testing';
        nextAgent = 'qa_agent';
        break;
      }

      case 'testing':
        nextStatus = 'ready_for_prod';
        nextAgent = 'human_validator';
        break;

      case 'ready_for_prod':
        if (approved) {
          approvals.deployApproved = true;
          if (skipNodeDeploy || !artifacts.branch) {
            nextStatus = 'deployed';
            nextAgent = 'release_agent';
            executionStatus = 'completed';
            requestedAction = null;
          } else {
            nextStatus = 'ready_for_prod';
            nextAgent = 'release_agent';
            executionStatus = 'queued';
            requestedAction = 'deploy';
          }
        } else {
          return res.status(400).json({
            success: false,
            message: 'Se requiere aprobación final humana para desplegar a producción'
          });
        }
        break;

      default:
        break;
    }

    const updated = await AgentTaskRepository.update(taskId, {
      status: nextStatus,
      currentAgent: nextAgent,
      executionStatus,
      requestedAction,
      approvals,
      artifacts,
      actionNote: actionNote || `Avanzado a ${nextStatus}`,
      note: req.body?.note || ''
    });

    // Si es deploy en modo Ergo Cloud, disparar el workflow de merge en GitHub Actions
    if (requestedAction === 'deploy' && updated.executionEngine === 'ergo-cloud') {
      try {
        await dispatchGithubErgoWorkflow(updated, 'deploy');
      } catch (dispatchError) {
        await AgentTaskRepository.update(taskId, {
          executionStatus: 'failed',
          requestedAction: null,
          lastError: dispatchError.message
        });
        return res.status(502).json({
          success: false,
          message: dispatchError.message
        });
      }
    }

    res.json({
      success: true,
      data: updated,
      message:
        requestedAction === 'deploy'
          ? `Despliegue encolado (${updated.executionEngine})`
          : `Tarea avanzada a la etapa: ${nextStatus}`
    });
  } catch (error) {
    next(error);
  }
};

exports.deleteTask = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    await AgentTaskRepository.delete(taskId);
    res.json({
      success: true,
      message: 'Tarea eliminada exitosamente'
    });
  } catch (error) {
    next(error);
  }
};
