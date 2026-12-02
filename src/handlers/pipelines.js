// src/handlers/pipelines.js
const PipelineRepository = require('../repositories/PipelineRepository');
const PipelineService = require('../services/PipelineService');

exports.getAllPipelines = async (req, res, next) => {
  try {
    let pipelines = await PipelineRepository.getAll();
    const tenant = req.tenant;

    // Si el usuario no es admin y pertenece a una empresa, filtrar estrictamente por su empresa
    if (tenant && !tenant.isAdmin && tenant.isEnterprise) {
      pipelines = pipelines.filter(p => tenant.clientIds.includes(p.clientId));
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
    const pipeline = await PipelineRepository.create(req.body);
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
    const pipeline = await PipelineRepository.update(pipelineId, req.body);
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
    const isLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
    const isSync = req.query.sync === 'true' ||
                   req.body?.isSync === true ||
                   req.body?.mode === 'live_realtime' ||
                   (isLambda && pipelineId === 'gemini-catalog-builder' && req.query.sync !== 'false');

    // En AWS Lambda, una promesa sin await se congela al devolver 200;
    // ejecutamos con await para pipelines AI rápidos o cuando se solicita sync=true.
    const processId = await PipelineService.start(pipelineId, req.body, { isSync });
    res.json({
      success: true,
      processId,
      isSync
    });
  } catch (error) {
    next(error);
  }
};
