// src/services/BookingService.js
const BotRecordRepository = require('../repositories/BotRecordRepository');
const { nowColombiaISO } = require('../utils/time');
const { getColombiaHoliday } = require('../utils/colombiaHolidays');

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_ALIASES = {
  dom: 'sun', domingo: 'sun', sun: 'sun',
  lun: 'mon', lunes: 'mon', mon: 'mon',
  mar: 'tue', martes: 'tue', tue: 'tue',
  mie: 'wed', miercoles: 'wed', miércoles: 'wed', wed: 'wed',
  jue: 'thu', jueves: 'thu', thu: 'thu',
  vie: 'fri', viernes: 'fri', fri: 'fri',
  sab: 'sat', sabado: 'sat', sábado: 'sat', sat: 'sat'
};

const normalizeText = (text = '') =>
  String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const timeToMinutes = (hhmm = '00:00') => {
  const [h, m] = String(hhmm).split(':').map((n) => parseInt(n, 10) || 0);
  return h * 60 + m;
};

const minutesToTime = (totalMinutes) => {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

const getTodayColombia = () => {
  const iso = nowColombiaISO(); // e.g. 2026-12-07T15:20:00-05:00
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11, 16)
  };
};

const getWeekdayKey = (dateStr) => {
  const [y, m, d] = String(dateStr).split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return DAY_KEYS[dt.getUTCDay()];
};

const getStaffRangesForDay = (staffMember, dayKey) => {
  const schedule = staffMember?.schedule || {};
  for (const [k, ranges] of Object.entries(schedule)) {
    const mapped = DAY_ALIASES[normalizeText(k)] || normalizeText(k);
    if (mapped === dayKey) {
      if (Array.isArray(ranges)) return ranges.filter(Boolean);
      if (typeof ranges === 'string' && ranges.includes('-')) return [ranges];
    }
  }
  return [];
};

class BookingService {
  static getBookingConfig(bot) {
    const cfg = bot?.bookingConfig || {};
    return {
      timezone: cfg.timezone || 'America/Bogota',
      slotIntervalMin: Math.max(10, Number(cfg.slotIntervalMin) || 30),
      holidayMode: cfg.holidayMode || 'normal', // 'normal' | 'closed' | 'special'
      holidayHours: cfg.holidayHours || '09:00-15:00',
      closedDates: Array.isArray(cfg.closedDates) ? cfg.closedDates.filter((d) => d && d.date) : [],
      services: Array.isArray(cfg.services) ? cfg.services.filter((s) => s && s.active !== false) : [],
      staff: Array.isArray(cfg.staff) ? cfg.staff.filter((s) => s && s.active !== false) : []
    };
  }

  static findService(bot, serviceIdOrName) {
    const { services } = this.getBookingConfig(bot);
    if (!serviceIdOrName) return services[0] || null;
    const needle = normalizeText(serviceIdOrName);
    return (
      services.find((s) => normalizeText(s.id) === needle || normalizeText(s.name) === needle) ||
      services.find((s) => normalizeText(s.name).includes(needle) || needle.includes(normalizeText(s.name))) ||
      null
    );
  }

  static findStaff(bot, staffIdOrName) {
    const { staff } = this.getBookingConfig(bot);
    if (!staffIdOrName) return null;
    const needle = normalizeText(staffIdOrName);
    return (
      staff.find((s) => normalizeText(s.id) === needle || normalizeText(s.name) === needle) ||
      staff.find((s) => normalizeText(s.name).includes(needle) || needle.includes(normalizeText(s.name))) ||
      null
    );
  }

  /**
   * Calcula de forma 100% determinista los horarios disponibles para una fecha dada,
   * cruzando horarios laborales de cada especialista vs citas/bloqueos activos en DynamoDB.
   */
  static async getAvailableSlots(bot, date, { staffId = null, serviceId = null } = {}) {
    const config = this.getBookingConfig(bot);
    const dayKey = getWeekdayKey(date);
    if (!dayKey) {
      throw new Error('Fecha inválida. Usa formato YYYY-MM-DD');
    }

    const service = serviceId ? this.findService(bot, serviceId) : config.services[0];
    const durationMin = Number(service?.durationMin) || config.slotIntervalMin;
    const interval = config.slotIntervalMin;

    // 1. Verificar fechas cerradas manuales del negocio (ej. Navidad, Año Nuevo, mantenimiento)
    const closedEntry = config.closedDates.find((c) => c.date === date);
    if (closedEntry) {
      return {
        date,
        dayKey,
        service: service || null,
        isClosed: true,
        closedReason: closedEntry.reason || 'Día cerrado por el negocio',
        staffAvailability: [],
        totalAvailableSlots: 0
      };
    }

    // 2. Verificar festivos nacionales de Colombia (Ley Emiliani)
    const colombiaHoliday = getColombiaHoliday(date);
    if (colombiaHoliday && config.holidayMode === 'closed') {
      return {
        date,
        dayKey,
        service: service || null,
        isClosed: true,
        holidayName: colombiaHoliday.name,
        closedReason: `Festivo en Colombia (${colombiaHoliday.name})`,
        staffAvailability: [],
        totalAvailableSlots: 0
      };
    }

    const useHolidaySpecialHours = Boolean(
      colombiaHoliday &&
      config.holidayMode === 'special' &&
      config.holidayHours &&
      String(config.holidayHours).includes('-')
    );

    let targetStaff = config.staff;
    if (staffId) {
      const matched = this.findStaff(bot, staffId);
      targetStaff = matched ? [matched] : [];
    }

    if (targetStaff.length === 0) {
      return {
        date,
        dayKey,
        service: service || null,
        isClosed: false,
        staffAvailability: [],
        totalAvailableSlots: 0
      };
    }

    const existingRecords = await BotRecordRepository.listAppointmentsByDate(bot.botId, date);
    const activeRecords = existingRecords.filter((r) => r.status !== 'cancelled');

    const today = getTodayColombia();
    const nowMinutes = date === today.date ? timeToMinutes(today.time) + 15 : -1;

    const staffAvailability = targetStaff.map((member) => {
      const memberIdNorm = normalizeText(member.id || member.name);
      const ranges = useHolidaySpecialHours
        ? [String(config.holidayHours).trim()]
        : getStaffRangesForDay(member, dayKey);

      const busyIntervals = activeRecords
        .filter((r) => normalizeText(r.staffId) === memberIdNorm)
        .map((r) => {
          const start = timeToMinutes(r.time);
          const end = start + (Number(r.durationMin) || interval);
          return { start, end };
        });

      const slots = [];
      for (const range of ranges) {
        const [startStr, endStr] = String(range).split('-').map((s) => s.trim());
        if (!startStr || !endStr) continue;

        const rangeStart = timeToMinutes(startStr);
        const rangeEnd = timeToMinutes(endStr);

        for (let cursor = rangeStart; cursor + durationMin <= rangeEnd; cursor += interval) {
          if (date < today.date) continue;
          if (nowMinutes >= 0 && cursor < nowMinutes) continue;

          const slotEnd = cursor + durationMin;
          const overlaps = busyIntervals.some((b) => cursor < b.end && slotEnd > b.start);
          if (!overlaps) {
            slots.push(minutesToTime(cursor));
          }
        }
      }

      return {
        staffId: member.id,
        staffName: member.name,
        slots
      };
    });

    const totalAvailableSlots = staffAvailability.reduce((acc, s) => acc + s.slots.length, 0);

    return {
      date,
      dayKey,
      service: service || null,
      isClosed: false,
      ...(colombiaHoliday ? { holidayName: colombiaHoliday.name } : {}),
      staffAvailability,
      totalAvailableSlots
    };
  }

  /**
   * Agenda una cita de forma atómica validando disponibilidad real y notificando al dueño.
   */
  static async bookAppointment(bot, payload) {
    const {
      date,
      time,
      staffId,
      staffName,
      serviceId,
      serviceName,
      customerName = '',
      customerPhone = '',
      notes = '',
      channel = 'whatsapp',
      sessionId = null,
      recordType = 'APPT'
    } = payload || {};

    if (!date || !time) {
      throw new Error('Los campos "date" (YYYY-MM-DD) y "time" (HH:MM) son obligatorios');
    }

    const config = this.getBookingConfig(bot);
    const service = this.findService(bot, serviceId || serviceName);
    const staffMember = this.findStaff(bot, staffId || staffName);

    if (!staffMember && recordType !== 'BLOCK') {
      throw new Error('No se encontró el especialista/barbero solicitado');
    }

    const resolvedStaffId = staffMember?.id || staffId;
    const resolvedStaffName = staffMember?.name || staffName || resolvedStaffId;
    const durationMin =
      recordType === 'BLOCK'
        ? Math.max(config.slotIntervalMin, Number(payload.durationMin) || 60)
        : Number(service?.durationMin) || config.slotIntervalMin;

    // Calcular todos los sub-slots que ocupa esta cita/bloqueo para transacción atómica multi-slot
    const startMin = timeToMinutes(time);
    const occupiedSlotTimes = [];
    for (let cursor = startMin; cursor < startMin + durationMin; cursor += config.slotIntervalMin) {
      occupiedSlotTimes.push(minutesToTime(cursor));
    }

    // Si es una cita normal (no bloqueo manual), verificar disponibilidad real
    if (recordType !== 'BLOCK') {
      const availability = await this.getAvailableSlots(bot, date, {
        staffId: resolvedStaffId,
        serviceId: service?.id
      });
      const memberAvail = availability.staffAvailability[0];
      if (!memberAvail || !memberAvail.slots.includes(time)) {
        const alternatives = memberAvail?.slots?.slice(0, 4) || [];
        const err = new Error(
          alternatives.length > 0
            ? `El horario ${time} con ${resolvedStaffName} ya no está disponible. Horarios libres: ${alternatives.join(', ')}`
            : `El horario ${time} con ${resolvedStaffName} no está disponible para el ${date}.`
        );
        err.code = 'SLOT_UNAVAILABLE';
        err.alternatives = alternatives;
        throw err;
      }
    }

    let created;
    try {
      created = await BotRecordRepository.createAppointment(bot.botId, {
        recordType,
        date,
        time,
        durationMin,
        occupiedSlotTimes,
        staffId: resolvedStaffId,
        staffName: resolvedStaffName,
        serviceId: service?.id || serviceId || null,
        serviceName: service?.name || serviceName || (recordType === 'BLOCK' ? 'Bloqueo de horario' : 'Cita'),
        price: recordType === 'BLOCK' ? 0 : Number(service?.price) || 0,
        customerName,
        customerPhone,
        notes,
        channel,
        sessionId
      });
    } catch (dbErr) {
      if (dbErr.name === 'ConditionalCheckFailedException' || dbErr.name === 'TransactionCanceledException') {
        const err = new Error(`Ese horario (${date} ${time} con ${resolvedStaffName}) acaba de ser reservado o bloqueado.`);
        err.code = 'SLOT_CONFLICT';
        throw err;
      }
      throw dbErr;
    }

    // Notificar al dueño del negocio por WhatsApp si tiene alertas activas y no es bloqueo manual
    if (recordType !== 'BLOCK' && (bot?.channels?.whatsapp?.notifyLeads || bot?.channels?.whatsapp?.leadNotificationNumber)) {
      try {
        const WhatsAppService = require('./WhatsAppService');
        const priceFmt = created.price > 0 ? ` ($${created.price.toLocaleString('es-CO')})` : '';
        await WhatsAppService.sendLeadNotification({
          bot,
          sessionId: sessionId || created.appointmentId,
          channel,
          leadData: {
            name: customerName || 'Cliente',
            phone: customerPhone || null,
            projectSummary: `Cita #${created.appointmentId}: ${created.serviceName}${priceFmt} con ${created.staffName} el ${created.date} a las ${created.time}`
          },
          lastMessage: notes || `Reserva confirmada el ${created.date} a las ${created.time}`,
          reason: 'lead_captured'
        });
      } catch (notifyErr) {
        console.warn('[BookingService] Advertencia enviando alerta de cita:', notifyErr.message);
      }
    }

    return created;
  }

  /**
   * Consulta citas futuras activas de un cliente por su número de WhatsApp/teléfono.
   */
  static async getUpcomingAppointmentsByPhone(botId, phone) {
    const all = await BotRecordRepository.listAppointmentsByCustomerPhone(botId, phone);
    const today = getTodayColombia();
    return all
      .filter((a) => a.status === 'confirmed' && a.recordType !== 'BLOCK' && a.recordType !== 'SLOT_LOCK')
      .filter((a) => a.date > today.date || (a.date === today.date && a.time >= today.time))
      .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  }

  /**
   * Cancela una cita (liberando todos sus sub-slots atómicamente) y avisa al dueño.
   */
  static async cancelAppointment(bot, { date, sk, reason = 'Cancelada por el cliente', channel = 'whatsapp', sessionId = null }) {
    const existing = await BotRecordRepository.getAppointment(bot.botId, date, sk);
    if (!existing) {
      throw new Error('No se encontró la cita a cancelar');
    }

    const cancelled = await BotRecordRepository.updateAppointmentStatus(bot.botId, date, sk, 'cancelled');

    if (bot?.channels?.whatsapp?.notifyLeads || bot?.channels?.whatsapp?.leadNotificationNumber) {
      try {
        const WhatsAppService = require('./WhatsAppService');
        await WhatsAppService.sendLeadNotification({
          bot,
          sessionId: sessionId || existing.appointmentId,
          channel,
          leadData: {
            name: existing.customerName || 'Cliente',
            phone: existing.customerPhone || null,
            projectSummary: `❌ Cita #${existing.appointmentId} CANCELADA: ${existing.serviceName} con ${existing.staffName} (${existing.date} ${existing.time})`
          },
          lastMessage: reason,
          reason: 'lead_updated'
        });
      } catch (notifyErr) {
        console.warn('[BookingService] Advertencia enviando alerta de cancelación:', notifyErr.message);
      }
    }

    return cancelled;
  }

  /**
   * Reprograma una cita de forma segura: primero reserva el nuevo horario atómicamente
   * y SOLO si tiene éxito cancela la cita anterior (nunca deja al cliente sin cita).
   */
  static async rescheduleAppointment(bot, { existingAppt, newDate, newTime, newStaffId = null, channel = 'whatsapp', sessionId = null }) {
    const targetStaffId = newStaffId || existingAppt.staffId;
    const targetStaffName = newStaffId
      ? this.findStaff(bot, newStaffId)?.name || newStaffId
      : existingAppt.staffName;

    const newAppt = await this.bookAppointment(bot, {
      date: newDate,
      time: newTime,
      staffId: targetStaffId,
      staffName: targetStaffName,
      serviceId: existingAppt.serviceId,
      serviceName: existingAppt.serviceName,
      customerName: existingAppt.customerName,
      customerPhone: existingAppt.customerPhone,
      notes: `Reprogramada desde ${existingAppt.date} ${existingAppt.time}`,
      channel,
      sessionId
    });

    // Liberar la cita anterior sin duplicar alertas innecesarias
    await BotRecordRepository.updateAppointmentStatus(bot.botId, existingAppt.date, existingAppt.sk, 'cancelled');

    return newAppt;
  }
}

module.exports = BookingService;
