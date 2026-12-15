// src/services/pipeline/TemplateEngine.js
/**
 * Motor de resolución de templates ({{input.x}}, {{nodes.y.z}}, {{config.ENV}})
 * y evaluación de expresiones condicionales para pipelines.
 */

function resolveTemplate(template, state) {
  if (!template) return template;

  if (typeof template === 'object') {
    if (Array.isArray(template)) {
      return template.map(item => resolveTemplate(item, state));
    }

    const resolvedObj = {};
    for (const [key, value] of Object.entries(template)) {
      resolvedObj[key] = resolveTemplate(value, state);
    }
    return resolvedObj;
  }

  if (typeof template !== 'string') return template;

  // Navegación tolerante a mayúsculas en state.nodes (ej: Rag_Search -> rag_search)
  const resolvePath = (pathStr) => {
    const parts = pathStr.split('.');
    let current = state;
    for (let idx = 0; idx < parts.length; idx++) {
      const part = parts[idx];
      if (!current || typeof current !== 'object') {
        return { found: false, missingPart: part };
      }
      if (current[part] !== undefined) {
        current = current[part];
      } else if (idx === 1 && parts[0] === 'nodes') {
        const ciKey = Object.keys(current).find(k => k.toLowerCase() === part.toLowerCase());
        if (ciKey !== undefined) {
          current = current[ciKey];
        } else {
          return { found: false, missingPart: part };
        }
      } else {
        return { found: false, missingPart: part };
      }
    }
    return { found: true, value: current };
  };

  // Si el template es exactamente un tag {{variable}}, devolvemos el valor crudo (obj, array, etc)
  const trimmed = template.trim();
  const tagMatch = trimmed.match(/^\{\{(.+?)\}\}$/);

  if (tagMatch && !trimmed.includes('}} {{')) {
    const path = tagMatch[1].trim();
    const lookup = resolvePath(path);
    if (lookup.found) return lookup.value;
  }

  // Reemplazo estándar para templates compuestos (devuelve siempre string)
  return template.replace(/\{\{([^}]+)\}\}/g, (match, path) => {
    const trimmedPath = path.trim();

    if (trimmedPath.startsWith('config.')) {
      const envVar = trimmedPath.replace(/^config\./, '');
      return process.env[envVar] !== undefined ? process.env[envVar] : '';
    }

    const lookup = resolvePath(trimmedPath);
    if (!lookup.found) {
      console.warn(`[Pipeline] Variable {{${trimmedPath}}} no resuelta. Falta '${lookup.missingPart}' en el estado.`);
      return match;
    }

    const current = lookup.value;
    return typeof current === 'object' ? JSON.stringify(current) : current;
  });
}

function compareValues(left, operator, right) {
  const leftNum = Number(left);
  const rightNum = Number(right);
  const areNumbers = !isNaN(leftNum) && !isNaN(rightNum) && typeof left !== 'boolean' && typeof right !== 'boolean';

  const valL = areNumbers ? leftNum : left;
  const valR = areNumbers ? rightNum : right;

  switch (operator) {
    case '>':
      return valL > valR;
    case '<':
      return valL < valR;
    case '>=':
      return valL >= valR;
    case '<=':
      return valL <= valR;
    case '==':
    case '===':
    case 'equals':
      return valL == valR;
    case '!=':
    case '!==':
      return valL != valR;
    case 'includes':
    case 'contains':
      if (Array.isArray(valL)) return valL.includes(valR);
      return String(valL).includes(String(valR));
    case 'empty':
      return valL === null || valL === undefined || valL === '' || (Array.isArray(valL) && valL.length === 0);
    case 'notEmpty':
      return valL !== null && valL !== undefined && valL !== '' && (!Array.isArray(valL) || valL.length > 0);
    default:
      console.warn(`[Pipeline] Operador condicional desconocido: ${operator}`);
      return false;
  }
}

function evaluateExpression(expression, state) {
  const resolvedExp = resolveTemplate(expression, state);

  const opRegex = /^(.*?)\s*(>=|<=|===|!==|==|!=|>|<|includes|contains)\s*(.*)$/;
  const match = String(resolvedExp).trim().match(opRegex);

  if (!match) {
    const val = resolveTemplate(expression, state);
    return Boolean(val && val !== 'false' && val !== '0');
  }

  let [, leftStr, op, rightStr] = match;
  leftStr = leftStr.trim();
  rightStr = rightStr.trim();

  const parseVal = (v) => {
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (v === 'null') return null;
    if (v === 'undefined') return undefined;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      return v.slice(1, -1);
    }
    if (!isNaN(Number(v))) return Number(v);
    return v;
  };

  return compareValues(parseVal(leftStr), op, parseVal(rightStr));
}

function evaluateConditionRule(config, state) {
  const { expression, left, operator, right } = config;

  if (expression && typeof expression === 'string') {
    return evaluateExpression(expression, state);
  }

  if (operator) {
    const resolvedLeft = resolveTemplate(left, state);
    const resolvedRight = resolveTemplate(right, state);
    return compareValues(resolvedLeft, operator, resolvedRight);
  }

  return false;
}

function evaluateBranches(branches, state) {
  for (const branch of branches) {
    if (branch.if) {
      const matches = evaluateExpression(branch.if, state);
      if (matches) {
        return branch.then;
      }
    }
  }
  return undefined;
}

module.exports = {
  resolveTemplate,
  compareValues,
  evaluateExpression,
  evaluateConditionRule,
  evaluateBranches
};
