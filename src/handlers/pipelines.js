// src/handlers/pipelines.js
const PipelineRepository = require('../repositories/PipelineRepository');
const PipelineService = require('../services/PipelineService');

const canAccessPipeline = (tenant, pipeline) => {
  if (!tenant || tenant.isAdmin) return true;
  if (!pipeline) return false;
  if (Array.isArray(tenant.clientIds) && tenant.clientIds.includes(pipeline.clientId)) return true;
  if (tenant.userId && pipeline.ownerUserId && pipeline.ownerUserId === tenant.userId) return true;
  return false;
};

exports.getAllPipelines = async (req, res, next) => {
  try {
    let pipelines = await PipelineRepository.getAll();
    const tenant = req.tenant;

    // Aislamiento estricto por workspace/empresa para cualquier usuario no admin
    if (tenant && !tenant.isAdmin) {
      pipelines = pipelines.filter((p) => canAccessPipeline(tenant, p));
    }

    res.json({
      success: true,
      data: pipelines,
      total: pipelines.length
    });
  } catch (error) {
    next(error);
  }
};

exports.getPipeline = async (req, res, next) => {
  try {
    const { pipelineId } = req.params;
    const pipeline = await PipelineRepository.getById(pipelineId);
    if (!pipeline) {
      return res.status(404).json({
        success: false,
        message: 'Pipeline no encontrado'
      });
    }
    if (!canAccessPipeline(req.tenant, pipeline)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para ver este pipeline'
      });
    }
    res.json({
      success: true,
      data: pipeline
    });
  } catch (error) {
    next(error);
  }
};

exports.createPipeline = async (req, res, next) => {
  try {
    const tenant = req.tenant;
    const payload = { ...req.body };

    if (tenant && !tenant.isAdmin) {
      const allowed = Array.isArray(tenant.clientIds) ? tenant.clientIds : [];
      payload.clientId =
        payload.clientId && allowed.includes(payload.clientId)
          ? payload.clientId
          : tenant.defaultClientId;
      payload.ownerUserId = tenant.userId || req.user?.userId || null;
      payload.ownerEmail = tenant.email || req.user?.email || null;

      // Validar cuota de pipelines según el plan del usuario
      const maxPipelines = tenant.planLimits?.maxPipelines ?? 3;
      const allPipelines = await PipelineRepository.getAll();
      const ownedCount = allPipelines.filter((p) => canAccessPipeline(tenant, p)).length;
      if (ownedCount >= maxPipelines) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_LIMIT_REACHED',
          message: `Alcanzaste el límite de tu plan (${maxPipelines} pipelines). Mejora tu plan para crear más automatizaciones.`
        });
      }
    }

    const pipeline = await PipelineRepository.create(payload);
    res.status(201).json({
      success: true,
      data: pipeline,
      message: `Pipeline ${pipeline.pipelineId} creado exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

exports.updatePipeline = async (req, res, next) => {
  try {
    const { pipelineId } = req.params;
    const existing = await PipelineRepository.getById(pipelineId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Pipeline no encontrado' });
    }
    if (!canAccessPipeline(req.tenant, existing)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para modificar este pipeline'
      });
    }

    const payload = { ...req.body };
    if (req.tenant && !req.tenant.isAdmin) {
      payload.clientId = existing.clientId;
    }

    const pipeline = await PipelineRepository.update(pipelineId, payload);
    res.json({
      success: true,
      data: pipeline,
      message: `Pipeline ${pipelineId} actualizado exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

exports.deletePipeline = async (req, res, next) => {
  try {
    const { pipelineId } = req.params;
    const existing = await PipelineRepository.getById(pipelineId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Pipeline no encontrado' });
    }
    if (!canAccessPipeline(req.tenant, existing)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para eliminar este pipeline'
      });
    }

    await PipelineRepository.delete(pipelineId);
    res.json({
      success: true,
      message: `Pipeline ${pipelineId} eliminado exitosamente`
    });
  } catch (error) {
    next(error);
  }
};

exports.runPipeline = async (req, res, next) => {
  try {
    const { pipelineId } = req.params;
    const existing = await PipelineRepository.getById(pipelineId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Pipeline no encontrado' });
    }
    if (!canAccessPipeline(req.tenant, existing)) {
      return res.status(403).json({
        success: false,
        message: 'No tienes permisos para ejecutar este pipeline'
      });
    }

    const isLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
    const isSync = req.query.sync === 'true' ||
                   req.body?.isSync === true ||
                   req.body?.mode === 'live_realtime' ||
                   (isLambda && pipelineId === 'gemini-catalog-builder' && req.query.sync !== 'false');

    // En AWS Lambda, una promesa sin await se congela al devolver 200;
    // ejecutamos con await para pipelines AI rápidos o cuando se solicita sync=true.
    const processId = await PipelineService.start(pipelineId, req.body, {
      isSync,
      userId: req.user?.userId || req.tenant?.userId || null,
      userEmail: req.user?.email || req.tenant?.email || null,
      clientId: existing.clientId || req.tenant?.defaultClientId || null
    });
    res.json({
      success: true,
      processId,
      isSync
    });
  } catch (error) {
    next(error);
  }
};
