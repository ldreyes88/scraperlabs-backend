// scripts/ingest-caribe-partes.js
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const CaribePartesRepository = require('../src/repositories/CaribePartesRepository');

const DEFAULT_CSV = path.join(__dirname, '../data/BD CARIBE PARTES.csv');
const CSV_PATH = process.env.CSV_PATH || DEFAULT_CSV;
const CATALOG_ID = process.env.CATALOG_ID || 'caribe-partes';

function parsePrice(raw) {
  if (!raw) return 0;
  // Formato colombiano ej: 150.000,00 -> 150000
  const clean = String(raw).replace(/\./g, '').replace(/,/g, '.').trim();
  const num = parseFloat(clean);
  return Number.isNaN(num) ? 0 : Math.round(num);
}

function parseStock(raw) {
  if (!raw) return 0;
  const num = parseInt(String(raw).trim(), 10);
  return Number.isNaN(num) ? 0 : Math.max(0, num);
}

function formatCurrency(amount) {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(amount);
}

function extractOemReference(nombreOriginal = '') {
  const parts = String(nombreOriginal).split('/').map(s => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (last.length >= 3 && last.length <= 28 && /\d/.test(last)) {
      return last;
    }
  }
  return '';
}

async function runIngestion() {
  console.log(`[Ingestion] Leyendo archivo desde: ${CSV_PATH}`);
  if (!fs.existsSync(CSV_PATH)) {
    console.error(`El archivo no existe en: ${CSV_PATH}`);
    process.exit(1);
  }

  const rawBuffer = fs.readFileSync(CSV_PATH);
  // Si contiene 0x84 (MacRoman Ñ) y no es UTF-8 válido con Ñ, decodificar MacRoman
  const hasMacRomanNtilde = rawBuffer.includes(0x84);
  const content = hasMacRomanNtilde
    ? CaribePartesRepository.decodeMacRomanBuffer(rawBuffer)
    : rawBuffer.toString('utf8');

  const lines = content.split(/\r?\n/).filter(l => l && l.trim().length > 0);
  const nowIso = new Date().toISOString();
  const items = [];

  for (let idx = 1; idx < lines.length; idx++) {
    const lineNumber = idx + 1;
    const parts = lines[idx].split(';');
    if (parts.length < 6) continue;

    let rawCodigo;
    let rawNombre;
    let rawMarca;
    let rawGrupo;
    let stockTotal = 0;
    let saldoAlmacen = 0;
    let saldoBodega = 0;
    let saldoConsignacion = 0;
    let rawPrecio;

    if (parts.length >= 8) {
      // Formato legado de 8 columnas: codigo;nombre;marca;grupo;almacen;bodega;consig;precio
      [rawCodigo, rawNombre, rawMarca, rawGrupo] = parts;
      saldoAlmacen = parseStock(parts[4]);
      saldoBodega = parseStock(parts[5]);
      saldoConsignacion = parseStock(parts[6]);
      stockTotal = saldoAlmacen + saldoBodega + saldoConsignacion;
      rawPrecio = parts[7];
    } else {
      // Formato BD CARIBE PARTES.csv (6 columnas): codigo de barras;PRODUCTO;MARCA;CATEGORIA;SALDO;PRECIO
      [rawCodigo, rawNombre, rawMarca, rawGrupo] = parts;
      saldoAlmacen = parseStock(parts[4]);
      stockTotal = saldoAlmacen;
      rawPrecio = parts[5];
    }

    const codigo = (rawCodigo || '').trim();
    const nombreOriginal = (rawNombre || '').trim();
    if (!codigo && !nombreOriginal) continue;

    const marca = (rawMarca || 'GENERICA').trim().toUpperCase();
    const grupo = (rawGrupo || 'REPUESTOS').trim().toUpperCase();
    const precio = parsePrice(rawPrecio);
    const codigoLimpio = codigo.replace(/[^a-zA-Z0-9]/g, '');
    const referenciaOEM = extractOemReference(nombreOriginal);
    const searchText = CaribePartesRepository.normalizeAutoText(
      `${codigo} ${codigoLimpio} ${referenciaOEM} ${nombreOriginal} ${marca} ${grupo}`
    );

    const pkPrefix = CATALOG_ID === 'caribe-partes' ? 'PART#CP#' : `PART#${CATALOG_ID.toUpperCase()}#`;

    items.push({
      PK: `${pkPrefix}${codigoLimpio || 'AUTO'}#${lineNumber}`,
      SK: 'METADATA',
      catalogId: CATALOG_ID,
      lineNumber,
      codigo,
      codigoLimpio,
      referenciaOEM,
      nombreOriginal,
      marca,
      grupo,
      saldoAlmacen,
      saldoBodega,
      saldoConsignacion,
      stockTotal,
      disponible: stockTotal > 0,
      precio,
      precioFormato: formatCurrency(precio),
      searchText,
      GSI1PK: `GRUPO#${grupo}`,
      GSI1SK: `MARCA#${marca}#PART#${codigoLimpio}#${lineNumber}`,
      updatedAt: nowIso
    });
  }

  console.log(`[Ingestion] Parseados ${items.length} productos para catalogId="${CATALOG_ID}".`);
  console.log('[Ingestion] Guardando en DynamoDB (ScraperLab-Products-CaribePartes)...');

  const STEP = 1000;
  const tStart = Date.now();
  for (let i = 0; i < items.length; i += STEP) {
    const slice = items.slice(i, i + STEP);
    await CaribePartesRepository.batchWrite(slice);
    const done = Math.min(i + STEP, items.length);
    const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
    console.log(`  -> Cargados ${done} / ${items.length} productos (${elapsed}s)`);
  }

  CaribePartesRepository.invalidateCache();
  console.log(`[Ingestion] ¡Carga completada con éxito (${items.length} SKUs en ${((Date.now() - tStart) / 1000).toFixed(1)}s)!`);
}

runIngestion().catch(err => {
  console.error('[Ingestion] Error durante la carga:', err);
  process.exit(1);
});
