const fs = require('fs');
const path = require('path');
const { dynamoDB, TABLES } = require('../config/database');
const {
  GetCommand,
  PutCommand,
  ScanCommand,
  DeleteCommand,
  UpdateCommand
} = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO } = require('../utils/time');

const IS_LAMBDA = !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const LOCAL_FALLBACK_FILE = path.join(__dirname, '../../data/agent_tasks.json');
const NODE_PREFIX = 'NODE#';
const NODE_ONLINE_THRESHOLD_MS = 45 * 1000;

function ensureLocalDir() {
  if (IS_LAMBDA) return;
  const dir = path.dirname(LOCAL_FALLBACK_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readLocalItems() {
  if (IS_LAMBDA) return [];
  ensureLocalDir();
  if (!fs.existsSync(LOCAL_FALLBACK_FILE)) return [];
  try {
    const raw = fs.readFileSync(LOCAL_FALLBACK_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalItems(items) {
  if (IS_LAMBDA) return;
  try {
    ensureLocalDir();
    fs.writeFileSync(LOCAL_FALLBACK_FILE, JSON.stringify(items, null, 2), 'utf-8');
  } catch (err) {
    console.warn(`[AgentTaskRepository] No se pudo escribir respaldo local: ${err.message}`);
  }
}

function formatNodeRecord(item) {
  if (!item) return null;
  const nowMs = Date.now();
  const lastSeenMs = item.lastSeenMs || (item.lastSeenAt ? new Date(item.lastSeenAt).getTime() : 0);
  const secondsAgo = lastSeenMs ? Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000)) : null;
  const online = lastSeenMs > 0 && nowMs - lastSeenMs <= NODE_ONLINE_THRESHOLD_MS;

  return {
    nodeId: item.nodeId || item.taskId.replace(NODE_PREFIX, ''),
    host: item.host || 'Mac M4',
    engine: item.engine || 'antigravity-sdk',
    status: online ? (item.status || 'idle') : 'offline',
    online,
    lastSeenAt: item.lastSeenAt || null,
    lastSeenSecondsAgo: secondsAgo,
    currentTaskId: online ? (item.currentTaskId || null) : null,
    currentTaskTitle: online ? (item.currentTaskTitle || null) : null,
    projects: item.projects || ['oferty', 'influenty', 'scraperlabs'],
    version: item.version || '1.0.0'
  };
}

class AgentTaskRepository {
  static get tableName() {
    return TABLES.AGENT_TASKS || process.env.AGENT_TASKS_TABLE_NAME || 'ScraperLab-AgentTasks';
  }

  static async scanRaw() {
    try {
      const result = await dynamoDB.send(
        new ScanCommand({
          TableName: this.tableName
        })
      );
      return result.Items || [];
    } catch (error) {
      if (IS_LAMBDA) throw error;
      console.warn(`[AgentTaskRepository] DynamoDB no disponible (${error.message}). Usando respaldo local.`);
      return readLocalItems();
    }
  }

  static async getAll() {
    const items = await this.scanRaw();
    const tasks = items.filter(
      (item) => item && item.taskId && !item.taskId.startsWith(NODE_PREFIX) && item.entityType !== 'node'
    );
    return tasks.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }

  static async getById(taskId) {
    try {
      const result = await dynamoDB.send(
        new GetCommand({
          TableName: this.tableName,
          Key: { taskId }
        })
      );
      if (result.Item) return result.Item;
      if (IS_LAMBDA) return null;
    } catch (error) {
      if (IS_LAMBDA) throw error;
      console.warn(`[AgentTaskRepository] Fallback local getById: ${error.message}`);
    }
    return readLocalItems().find((t) => t.taskId === taskId) || null;
  }

  static async create(taskData) {
    const now = nowColombiaISO ? nowColombiaISO() : new Date().toISOString();
    const task = {
      taskId: taskData.taskId || `task_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      entityType: 'task',
      title: taskData.title,
      project: taskData.project || 'oferty',
      repoTarget: taskData.repoTarget || null,
      executionEngine: taskData.executionEngine || 'antigravity-m4', // antigravity-m4 | ergo-m4 | ergo-cloud
      description: taskData.description || '',
      status: taskData.status || 'ideation',
      currentAgent: taskData.currentAgent || 'po_agent',
      priority: taskData.priority || 'medium',
      executionStatus: taskData.executionStatus || 'idle', // idle | queued | running | completed | failed
      requestedAction: taskData.requestedAction || null, // develop | deploy | null
      assignedNodeId: taskData.assignedNodeId || null,
      lastError: null,
      executionLogs: [],
      artifacts: taskData.artifacts || {
        spec: null,
        architecture: null,
        branch: null,
        diff: null,
        changedFiles: [],
        lintStatus: null,
        buildStatus: null,
        summary: null,
        tests: null,
        prUrl: null,
        tokenUsage: null,
        estimatedCostUsd: null
      },
      approvals: taskData.approvals || {
        architectureApproved: false,
        deployApproved: false
      },
      history: taskData.history || [
        {
          timestamp: now,
          agent: 'po_agent',
          action: 'created',
          note: 'Tarea creada en el backlog'
        }
      ],
      createdAt: now,
      updatedAt: now
    };

    try {
      await dynamoDB.send(
        new PutCommand({
          TableName: this.tableName,
          Item: task
        })
      );
    } catch (error) {
      if (IS_LAMBDA) throw error;
      console.warn(`[AgentTaskRepository] Fallback local create: ${error.message}`);
    }

    if (!IS_LAMBDA) {
      const local = readLocalItems();
      const idx = local.findIndex((t) => t.taskId === task.taskId);
      if (idx >= 0) local[idx] = task;
      else local.unshift(task);
      writeLocalItems(local);
    }

    return task;
  }

  static async update(taskId, updateData) {
    const existing = await this.getById(taskId);
    if (!existing) {
      throw new Error(`Tarea con ID ${taskId} no encontrada`);
    }

    const now = nowColombiaISO ? nowColombiaISO() : new Date().toISOString();
    const { actionNote, note, ...cleanFields } = updateData;

    const updated = {
      ...existing,
      ...cleanFields,
      taskId,
      entityType: 'task',
      updatedAt: now
    };

    if (actionNote) {
      updated.history = Array.isArray(updated.history) ? [...updated.history] : [];
      updated.history.push({
        timestamp: now,
        agent: cleanFields.currentAgent || updated.currentAgent,
        action: actionNote,
        note: note || ''
      });
    }

    try {
      await dynamoDB.send(
        new PutCommand({
          TableName: this.tableName,
          Item: updated
        })
      );
    } catch (error) {
      if (IS_LAMBDA) throw error;
      console.warn(`[AgentTaskRepository] Fallback local update: ${error.message}`);
    }

    if (!IS_LAMBDA) {
      const local = readLocalItems();
      const idx = local.findIndex((t) => t.taskId === taskId);
      if (idx >= 0) local[idx] = updated;
      else local.unshift(updated);
      writeLocalItems(local);
    }

    return updated;
  }

  static async claimTask(taskId, nodeId = 'mac-m4') {
    const now = nowColombiaISO ? nowColombiaISO() : new Date().toISOString();
    try {
      const result = await dynamoDB.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { taskId },
          ConditionExpression: 'executionStatus = :queued',
          UpdateExpression:
            'SET executionStatus = :running, assignedNodeId = :nodeId, updatedAt = :now, lastError = :nullVal',
          ExpressionAttributeValues: {
            ':queued': 'queued',
            ':running': 'running',
            ':nodeId': nodeId,
            ':now': now,
            ':nullVal': null
          },
          ReturnValues: 'ALL_NEW'
        })
      );
      return result.Attributes;
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') {
        return null;
      }
      if (IS_LAMBDA) throw error;
      // Fallback local
      const existing = await this.getById(taskId);
      if (!existing || existing.executionStatus !== 'queued') return null;
      return this.update(taskId, {
        executionStatus: 'running',
        assignedNodeId: nodeId,
        lastError: null,
        actionNote: `Nodo ${nodeId} inició ejecución`
      });
    }
  }

  static async appendLog(taskId, message, level = 'info') {
    const existing = await this.getById(taskId);
    if (!existing) return null;
    const now = nowColombiaISO ? nowColombiaISO() : new Date().toISOString();
    const logs = Array.isArray(existing.executionLogs) ? [...existing.executionLogs] : [];
    logs.push({ timestamp: now, level, message: String(message).slice(0, 500) });
    const trimmedLogs = logs.slice(-40);
    return this.update(taskId, { executionLogs: trimmedLogs });
  }

  static async getNextQueuedTask(projects = [], engines = ['antigravity-m4', 'ergo-m4']) {
    const tasks = await this.getAll();
    const queued = tasks
      .filter((t) => {
        if (t.executionStatus !== 'queued') return false;
        const taskEngine = t.executionEngine || 'antigravity-m4';
        if (Array.isArray(engines) && engines.length > 0 && !engines.includes(taskEngine)) {
          return false;
        }
        if (Array.isArray(projects) && projects.length > 0) {
          return projects.includes(t.project);
        }
        return true;
      })
      .sort((a, b) => new Date(a.updatedAt || a.createdAt || 0) - new Date(b.updatedAt || b.createdAt || 0));

    return queued[0] || null;
  }

  static async upsertNodeHeartbeat(nodeData = {}) {
    const nodeId = nodeData.nodeId || 'mac-m4';
    const taskId = `${NODE_PREFIX}${nodeId}`;
    const now = nowColombiaISO ? nowColombiaISO() : new Date().toISOString();
    const item = {
      taskId,
      entityType: 'node',
      nodeId,
      host: nodeData.host || 'Mac M4 Residencial',
      engine: nodeData.engine || 'antigravity-sdk',
      status: nodeData.status || 'idle',
      currentTaskId: nodeData.currentTaskId || null,
      currentTaskTitle: nodeData.currentTaskTitle || null,
      projects: nodeData.projects || ['oferty', 'influenty', 'scraperlabs'],
      version: nodeData.version || '1.0.0',
      lastSeenAt: now,
      lastSeenMs: Date.now(),
      updatedAt: now
    };

    try {
      await dynamoDB.send(
        new PutCommand({
          TableName: this.tableName,
          Item: item
        })
      );
    } catch (error) {
      if (IS_LAMBDA) throw error;
      console.warn(`[AgentTaskRepository] Fallback local heartbeat: ${error.message}`);
    }

    if (!IS_LAMBDA) {
      const local = readLocalItems();
      const idx = local.findIndex((t) => t.taskId === taskId);
      if (idx >= 0) local[idx] = item;
      else local.push(item);
      writeLocalItems(local);
    }

    return formatNodeRecord(item);
  }

  static async getAllNodes() {
    const items = await this.scanRaw();
    const nodes = items
      .filter((item) => item && (item.taskId?.startsWith(NODE_PREFIX) || item.entityType === 'node'))
      .map(formatNodeRecord);

    if (nodes.length === 0) {
      return [
        {
          nodeId: 'mac-m4',
          host: 'Mac M4 Residencial',
          engine: 'antigravity-sdk',
          status: 'offline',
          online: false,
          lastSeenAt: null,
          lastSeenSecondsAgo: null,
          currentTaskId: null,
          currentTaskTitle: null,
          projects: ['oferty', 'influenty', 'scraperlabs'],
          version: '1.0.0'
        }
      ];
    }

    return nodes;
  }

  static async delete(taskId) {
    try {
      await dynamoDB.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { taskId }
        })
      );
    } catch (error) {
      if (IS_LAMBDA) throw error;
      console.warn(`[AgentTaskRepository] Fallback local delete: ${error.message}`);
    }

    if (!IS_LAMBDA) {
      const local = readLocalItems().filter((t) => t.taskId !== taskId);
      writeLocalItems(local);
    }
    return true;
  }
}

module.exports = AgentTaskRepository;
