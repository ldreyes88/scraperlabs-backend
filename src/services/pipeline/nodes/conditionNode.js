// src/services/pipeline/nodes/conditionNode.js
const ProcessRepository = require('../../../repositories/ProcessRepository');
const { resolveTemplate, evaluateConditionRule } = require('../TemplateEngine');

async function handleCondition(node, state, pipeline) {
  const config = node.config || {};
  const {
    expression,
    operator,
    left,
    onTrue,
    onFalse,
    compare,
    onNoChange = 'STOP',
    onDifference = 'CONTINUE',
    forceEveryHours = null
  } = config;

  // CASO 1: Condición lógica por expresión o comparación directa
  if (expression || operator || (left && config.right !== undefined)) {
    const isMet = evaluateConditionRule(config, state);
    const nextNode = isMet ? onTrue : onFalse;

    console.log(`[ConditionNode] '${node.id}' - Evaluación: ${isMet ? 'TRUE' : 'FALSE'} -> Siguiente nodo: ${nextNode || (isMet ? (node.next || 'TERMINAR') : 'TERMINAR')}`);

    return {
      success: true,
      conditionResult: isMet,
      nextNode: nextNode !== undefined ? nextNode : (isMet ? node.next : null),
      action: nextNode === 'STOP' || (!isMet && onFalse === null) ? 'STOP' : 'CONTINUE',
      message: `Condición ${isMet ? 'cumplida (true)' : 'no cumplida (false)'}`
    };
  }

  // CASO 2: Comparación histórica contra proceso previo
  if (compare) {
    const currentValue = resolveTemplate(compare, state);
    console.log(`[ConditionNode] Valor actual para ${node.id}:`, currentValue);

    const lastProcess = await ProcessRepository.findLastByPipeline(pipeline.pipelineId, state.input);
    let hasChanged = true;

    if (lastProcess && lastProcess.steps) {
      const lastNodeResult = lastProcess.steps.find(s => s.nodeId === node.id);
      const lastValue = lastNodeResult?.output?.value;

      console.log(`[ConditionNode] Valor anterior para ${node.id}:`, lastValue);

      if (lastValue !== undefined && lastValue === currentValue) {
        hasChanged = false;

        if (forceEveryHours) {
          const lastTime = new Date(lastProcess.timestamp).getTime();
          const hoursSinceLast = (Date.now() - lastTime) / (1000 * 60 * 60);

          if (hoursSinceLast >= forceEveryHours) {
            console.log(`[ConditionNode] Forzando ejecución por tiempo transcurrido: ${hoursSinceLast.toFixed(1)}h >= ${forceEveryHours}h`);
            hasChanged = true;
          }
        }
      }
    }

    const action = hasChanged ? onDifference : onNoChange;
    console.log(`[ConditionNode] Resultado: ${hasChanged ? 'CAMBIO (o forzado)' : 'SIN CAMBIO'} -> Acción: ${action}`);

    return {
      success: true,
      value: currentValue,
      action,
      message: action === 'STOP' ? 'Condición cumplida para detener' : 'Condición cumplida para continuar'
    };
  }

  return { success: true, action: 'CONTINUE' };
}

module.exports = { handleCondition };
