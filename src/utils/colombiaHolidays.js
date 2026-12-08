// src/utils/colombiaHolidays.js
// Cálculo determinista de los 18 festivos oficiales de Colombia (Ley 51 de 1983 - Ley Emiliani)

const pad2 = (n) => String(n).padStart(2, '0');

const formatDateUTC = (dt) =>
  `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;

const addDaysUTC = (dt, days) => {
  const next = new Date(dt.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

// Algoritmo de Meeus/Jones/Butcher para Domingo de Pascua
const getEasterSundayUTC = (year) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
};

// Ley Emiliani: si no cae lunes, se traslada al lunes siguiente
const nextMondayUTC = (year, month, day) => {
  const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const dow = dt.getUTCDay(); // 0=Dom, 1=Lun ... 6=Sáb
  if (dow === 1) return dt;
  const diff = dow === 0 ? 1 : 8 - dow;
  return addDaysUTC(dt, diff);
};

const cacheByYear = new Map();

function getColombiaHolidays(year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1984 || y > 2100) return [];
  if (cacheByYear.has(y)) return cacheByYear.get(y);

  const easter = getEasterSundayUTC(y);
  const holidays = [
    // Fechas fijas
    { date: `${y}-01-01`, name: 'Año Nuevo' },
    { date: `${y}-05-01`, name: 'Día del Trabajo' },
    { date: `${y}-07-20`, name: 'Día de la Independencia' },
    { date: `${y}-08-07`, name: 'Batalla de Boyacá' },
    { date: `${y}-12-08`, name: 'Inmaculada Concepción' },
    { date: `${y}-12-25`, name: 'Navidad' },

    // Trasladados al lunes (Ley Emiliani)
    { date: formatDateUTC(nextMondayUTC(y, 1, 6)), name: 'Día de los Reyes Magos' },
    { date: formatDateUTC(nextMondayUTC(y, 3, 19)), name: 'Día de San José' },
    { date: formatDateUTC(nextMondayUTC(y, 6, 29)), name: 'San Pedro y San Pablo' },
    { date: formatDateUTC(nextMondayUTC(y, 8, 15)), name: 'Asunción de la Virgen' },
    { date: formatDateUTC(nextMondayUTC(y, 10, 12)), name: 'Día de la Raza' },
    { date: formatDateUTC(nextMondayUTC(y, 11, 1)), name: 'Todos los Santos' },
    { date: formatDateUTC(nextMondayUTC(y, 11, 11)), name: 'Independencia de Cartagena' },

    // Basados en Semana Santa / Pascua
    { date: formatDateUTC(addDaysUTC(easter, -3)), name: 'Jueves Santo' },
    { date: formatDateUTC(addDaysUTC(easter, -2)), name: 'Viernes Santo' },
    { date: formatDateUTC(addDaysUTC(easter, 43)), name: 'Ascensión del Señor' },
    { date: formatDateUTC(addDaysUTC(easter, 64)), name: 'Corpus Christi' },
    { date: formatDateUTC(addDaysUTC(easter, 71)), name: 'Sagrado Corazón de Jesús' }
  ];

  cacheByYear.set(y, holidays);
  return holidays;
}

function getColombiaHoliday(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const year = parseInt(dateStr.slice(0, 4), 10);
  const holidays = getColombiaHolidays(year);
  return holidays.find((h) => h.date === dateStr) || null;
}

module.exports = { getColombiaHolidays, getColombiaHoliday };
