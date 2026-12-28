// src/services/orchestrator/handlers/bookingHandler.js
/**
 * Módulo Modular de Citas & Agenda (Barberías, Spas, Consultorios, Talleres).
 * 100% determinista: mantiene borrador en sesión (`pendingBooking`), soporta cancelar/reprogramar
 * y agenda atómicamente multi-slot en `ScraperLab-BotRecords`.
 */
const BookingService = require('../../BookingService');
const BookingFlowService = require('../../BookingFlowService');
const AgentAIClient = require('../AgentAIClient');
const ChatSessionRepository = require('../../../repositories/ChatSessionRepository');
const { nowColombiaISO } = require('../../../utils/time');

function addDaysToDate(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

async function handleBooking({
  botConfig,
  message,
  history = [],
  entities = {},
  session,
  userContact,
  channel,
  sessionId
}) {
  const { bot } = botConfig;
  const config = BookingService.getBookingConfig(bot);
  const profile = BookingFlowService.resolveProfile(bot);
  const fmtPrice = (v = 0) => `${profile.currencySymbol}${Number(v || 0).toLocaleString(profile.locale)}`;
  const today = nowColombiaISO().slice(0, 10);
  const prevDraft = session?.metadata?.pendingBooking || {};

  const bookingAction = entities.bookingAction || prevDraft.bookingAction || 'book';
  const customerName =
    entities.customerName || prevDraft.customerName || session?.leadData?.name || userContact?.name || '';
  const customerPhone =
    entities.customerPhone || prevDraft.customerPhone || session?.leadData?.phone || userContact?.phone || '';

  // A. FLUJO DE CANCELACIÓN
  if (bookingAction === 'cancel') {
    if (!customerPhone) {
      return {
        reply: 'Para ubicar y cancelar tu cita, por favor indícame el número de teléfono o WhatsApp con el que la agendaste.',
        action: 'BOOKING_CANCEL_NEED_PHONE',
        actionData: {},
        interactiveOptions: null
      };
    }

    const upcoming = await BookingService.getUpcomingAppointmentsByPhone(bot.botId, customerPhone);
    if (upcoming.length === 0) {
      return {
        reply: `No encontré citas activas próximas asociadas a tu número en *${bot.name}*. Si deseas agendar una nueva cita, dime qué día y hora prefieres.`,
        action: 'BOOKING_NONE_FOUND',
        actionData: {},
        interactiveOptions: null
      };
    }

    const targetAppt = upcoming[0];
    await BookingService.cancelAppointment(bot, {
      date: targetAppt.date,
      sk: targetAppt.sk,
      reason: message,
      channel,
      sessionId
    });
    await ChatSessionRepository.updateMetadata(sessionId, { pendingBooking: null }).catch(() => {});

    return {
      reply: `✅ Tu cita *#${targetAppt.appointmentId}* (*${targetAppt.serviceName}* con *${targetAppt.staffName}* el *${targetAppt.date}* a las *${targetAppt.time}*) ha sido *cancelada* y el horario quedó liberado.\n\nCuando desees agendar de nuevo, solo escríbenos por aquí.`,
      action: 'BOOKING_CANCELLED',
      actionData: { appointment: targetAppt },
      interactiveOptions: null
    };
  }

  // B. FLUJO DE REPROGRAMACIÓN SEGURA (reserva nuevo -> cancela anterior)
  if (bookingAction === 'reschedule') {
    if (!customerPhone) {
      return {
        reply: 'Para reprogramar tu cita, por favor compárteme el número de teléfono con el que la agendaste.',
        action: 'BOOKING_RESCHEDULE_NEED_PHONE',
        actionData: {},
        interactiveOptions: null
      };
    }

    const upcoming = await BookingService.getUpcomingAppointmentsByPhone(bot.botId, customerPhone);
    if (upcoming.length === 0) {
      return {
        reply: `No encontré citas activas próximas para reprogramar en *${bot.name}*. ¿Deseas agendar una cita nueva?`,
        action: 'BOOKING_NONE_FOUND',
        actionData: {},
        interactiveOptions: null
      };
    }

    const existingAppt = upcoming[0];
    const newDate =
      entities.date && /^\d{4}-\d{2}-\d{2}$/.test(entities.date)
        ? entities.date
        : prevDraft.date || existingAppt.date;
    const newTime = entities.time || prevDraft.time || null;
    const requestedStaff = entities.staffName ? BookingService.findStaff(bot, entities.staffName) : null;

    if (newDate && newTime) {
      try {
        const moved = await BookingService.rescheduleAppointment(bot, {
          existingAppt,
          newDate,
          newTime,
          newStaffId: requestedStaff?.id || existingAppt.staffId,
          channel,
          sessionId
        });
        await ChatSessionRepository.updateMetadata(sessionId, { pendingBooking: null }).catch(() => {});

        return {
          reply: `✅ *¡Cita reprogramada exitosamente en ${bot.name}!*\n\n• *Nuevo código:* #${moved.appointmentId}\n• *Servicio:* ${moved.serviceName}\n• *Especialista:* ${moved.staffName}\n• *Nueva fecha:* ${moved.date}\n• *Nueva hora:* ${moved.time}\n\nTu horario anterior (${existingAppt.date} ${existingAppt.time}) quedó liberado automáticamente.`,
          action: 'BOOKING_RESCHEDULED',
          actionData: { oldAppointment: existingAppt, newAppointment: moved },
          interactiveOptions: null
        };
      } catch (moveErr) {
        if (moveErr.code === 'SLOT_UNAVAILABLE' || moveErr.code === 'SLOT_CONFLICT') {
          return {
            reply: `No pude mover tu cita porque ${moveErr.message} Tu cita actual (${existingAppt.date} a las ${existingAppt.time}) sigue intacta. ¿Qué otro horario prefieres?`,
            action: 'BOOKING_SLOT_UNAVAILABLE',
            actionData: { alternatives: moveErr.alternatives || [] },
            interactiveOptions: null
          };
        }
        console.error('[BookingHandler] Error reprogramando:', moveErr.message);
      }
    }

    const avail = await BookingService.getAvailableSlots(bot, newDate, {
      staffId: requestedStaff?.id || existingAppt.staffId,
      serviceId: existingAppt.serviceId
    });
    const freeSlots = avail.staffAvailability[0]?.slots?.slice(0, 8) || [];
    await ChatSessionRepository.updateMetadata(sessionId, {
      pendingBooking: {
        bookingAction: 'reschedule',
        date: newDate,
        staffName: requestedStaff?.name || existingAppt.staffName
      }
    }).catch(() => {});

    return {
      reply:
        freeSlots.length > 0
          ? `Tienes agendado *${existingAppt.serviceName}* con *${existingAppt.staffName}* el *${existingAppt.date}* a las *${existingAppt.time}*.\n\nHorarios libres para el *${newDate}*: ${freeSlots.join(', ')}.\n\n¿A qué hora deseas pasarla?`
          : `Tienes agendado *${existingAppt.serviceName}* con *${existingAppt.staffName}* el *${existingAppt.date}* a las *${existingAppt.time}*. No hay más espacios libres el *${newDate}*. ¿Para qué otra fecha te gustaría moverla?`,
      action: 'BOOKING_RESCHEDULE_OPTIONS',
      actionData: { existingAppt, freeSlots },
      interactiveOptions: null
    };
  }

  // C. FLUJO DE AGENDAMIENTO CON BORRADOR PERSISTENTE (pendingBooking)
  const draftDate =
    entities.date && /^\d{4}-\d{2}-\d{2}$/.test(entities.date) ? entities.date : prevDraft.date || null;
  const draftTime = entities.time || prevDraft.time || null;
  const draftServiceName = entities.serviceName || prevDraft.serviceName || null;
  const draftStaffName = entities.staffName || prevDraft.staffName || null;

  const matchedService = draftServiceName ? BookingService.findService(bot, draftServiceName) : config.services[0];
  const matchedStaff = draftStaffName ? BookingService.findStaff(bot, draftStaffName) : null;
  const effectiveStaff = matchedStaff || (config.staff.length === 1 ? config.staff[0] : null);

  const updatedDraft = {
    bookingAction: 'book',
    serviceId: matchedService?.id || prevDraft.serviceId || null,
    serviceName: matchedService?.name || draftServiceName || null,
    staffId: effectiveStaff?.id || prevDraft.staffId || null,
    staffName: effectiveStaff?.name || draftStaffName || null,
    date: draftDate,
    time: draftTime,
    customerName: customerName || null,
    customerPhone: customerPhone || null
  };
  await ChatSessionRepository.updateMetadata(sessionId, { pendingBooking: updatedDraft }).catch(() => {});

  // 1. Confirmación atómica multi-slot
  if (entities.confirmAction && draftDate && draftTime && effectiveStaff && matchedService) {
    try {
      const booked = await BookingService.bookAppointment(bot, {
        date: draftDate,
        time: draftTime,
        staffId: effectiveStaff.id,
        staffName: effectiveStaff.name,
        serviceId: matchedService.id,
        serviceName: matchedService.name,
        customerName: customerName || 'Cliente WhatsApp',
        customerPhone,
        notes: message,
        channel,
        sessionId
      });

      await ChatSessionRepository.updateMetadata(sessionId, { pendingBooking: null }).catch(() => {});

      const priceText = booked.price > 0 ? ` (${fmtPrice(booked.price)})` : '';
      return {
        reply:
          profile.messages.confirmed ||
          `✅ *¡${profile.appointmentLabel[0].toUpperCase()}${profile.appointmentLabel.slice(1)} confirmada en ${bot.name}!*\n\n• *Código:* #${booked.appointmentId}\n• *${profile.serviceLabel[0].toUpperCase()}${profile.serviceLabel.slice(1)}:* ${booked.serviceName}${priceText}\n• *${profile.specialistLabel[0].toUpperCase()}${profile.specialistLabel.slice(1)}:* ${booked.staffName}\n• *Fecha:* ${booked.date}\n• *Hora:* ${booked.time}\n${booked.customerName ? `• *Cliente:* ${booked.customerName}\n` : ''}\nTe esperamos. Si necesitas reprogramar o cancelar, solo escríbenos por este mismo chat.`,
        action: 'BOOKING_CONFIRMED',
        actionData: { appointment: booked },
        interactiveOptions: null
      };
    } catch (bookErr) {
      if (bookErr.code === 'SLOT_UNAVAILABLE' || bookErr.code === 'SLOT_CONFLICT') {
        return {
          reply: `Lo siento, ${bookErr.message} ¿Cuál de esos horarios te sirve mejor?`,
          action: 'BOOKING_SLOT_UNAVAILABLE',
          actionData: { alternatives: bookErr.alternatives || [] },
          interactiveOptions: null
        };
      }
      console.error('[BookingHandler] Error agendando:', bookErr.message);
    }
  }

  // 2. Consultar disponibilidad determinista real
  const targetDate = draftDate || today;
  let availability = { date: targetDate, staffAvailability: [], totalAvailableSlots: 0 };
  try {
    availability = await BookingService.getAvailableSlots(bot, targetDate, {
      staffId: matchedStaff?.id || null,
      serviceId: matchedService?.id || null
    });
  } catch (availErr) {
    console.warn('[BookingHandler] Error consultando disponibilidad:', availErr.message);
  }

  const servicesSummary = config.services
    .map((s) => `- ${s.name}: ${fmtPrice(s.price)} (${s.durationMin || 30} min)`)
    .join('\n');

  const slotsSummary = availability.isClosed
    ? `NEGOCIO CERRADO EL ${targetDate} — Motivo: ${availability.closedReason}. Informa amablemente que ese día estamos cerrados por ese motivo e invita al cliente a elegir otra fecha.`
    : availability.staffAvailability
        .map((s) => `- *${s.staffName}*: ${s.slots.length > 0 ? s.slots.slice(0, profile.maxSlotsShown).join(', ') : 'Sin horarios libres ese día'}`)
        .join('\n');

  const opCfg = AgentAIClient.getOperationConfig(botConfig, 'booking');
  const styleDirectives = AgentAIClient.buildStyleDirectives(botConfig);

  const prompt = `Eres el asistente oficial de agendamiento de "${bot.name}".
Fecha actual (Colombia): ${today}.
Fecha consultada: ${targetDate}.
Canal: ${channel}.
Terminología del negocio: ${profile.serviceLabel} / ${profile.specialistLabel} / ${profile.appointmentLabel}.${styleDirectives}

=== ${profile.servicePlural.toUpperCase()} DISPONIBLES (DATOS REALES) ===
${servicesSummary || `No hay ${profile.servicePlural} configurados aún.`}

=== DISPONIBILIDAD REAL PARA ${targetDate} (DYNAMODB - NO INVENTES OTROS HORARIOS) ===
${slotsSummary || `No hay ${profile.specialistPlural} con horario configurado para este día.`}

Borrador acumulado de la ${profile.appointmentLabel} hasta ahora:
${JSON.stringify(updatedDraft, null, 2)}

Historial reciente:
${(history || []).slice(-(opCfg.historyWindow || 6)).map((h) => `${h.role}: ${h.content}`).join('\n')}

Último mensaje del cliente: "${message}"

Instrucciones obligatorias:
1. Muestra ÚNICAMENTE ${profile.servicePlural}, ${profile.specialistPlural} y horarios que aparezcan en los bloques de DATOS REALES arriba. NUNCA inventes horarios ni precios.
2. Si el cliente no ha elegido ${profile.serviceLabel}, ${profile.specialistLabel}, fecha u hora, ayúdale proponiendo las opciones reales disponibles de forma clara y ordenada.
3. Si ya eligió ${profile.serviceLabel}, ${profile.specialistLabel}, fecha y hora que SÍ está en la lista de disponibles, muéstrale el resumen y pídele que responda *"Sí"* para dejar la ${profile.appointmentLabel} confirmada de inmediato.
4. Usa *asterisco simple* para negritas en WhatsApp, nunca **doble**. Sé amable, claro y conciso.`;

  let interactiveOptions = null;
  const staffAvailEntry = matchedStaff
    ? availability.staffAvailability.find((s) => s.staffId === matchedStaff.id)
    : availability.staffAvailability.find((s) => s.slots.length > 0);
  const hasOpenSlots = availability.totalAvailableSlots > 0 && !availability.isClosed;

  if (draftDate && draftTime && effectiveStaff && matchedService && staffAvailEntry?.slots?.includes(draftTime)) {
    interactiveOptions = {
      type: 'buttons',
      buttonLabel: 'Confirmar cita',
      items: [
        { id: 'confirm_yes', title: 'Sí, confirmar', value: 'Sí, confirmar la cita' },
        { id: 'change_time', title: 'Cambiar hora', value: 'Prefiero otra hora' }
      ]
    };
  } else if (!hasOpenSlots) {
    const tomorrow = addDaysToDate(targetDate, 1);
    const dayAfter = addDaysToDate(targetDate, 2);
    const items = [
      { id: `date_${tomorrow}`, title: `Mañana (${tomorrow.slice(5)})`, value: `Ver horarios para el ${tomorrow}` },
      { id: `date_${dayAfter}`, title: `Día ${dayAfter.slice(5)}`, value: `Ver horarios para el ${dayAfter}` }
    ];
    if (matchedStaff && config.staff.length > 1) {
      const other = config.staff.find((s) => s.id !== matchedStaff.id);
      if (other) {
        items.push({ id: `staff_${other.id}`, title: other.name.slice(0, 20), value: `Ver horarios con ${other.name}` });
      }
    }
    interactiveOptions = { type: 'buttons', buttonLabel: 'Elegir fecha', items };
  } else if (!draftServiceName && config.services.length > 1) {
    interactiveOptions = {
      type: config.services.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Elegir servicio',
      sectionTitle: 'Servicios',
      items: config.services.slice(0, 10).map((s) => ({
        id: `srv_${s.id}`,
        title: s.name.slice(0, 24),
        description: `$${Number(s.price || 0).toLocaleString('es-CO')} · ${s.durationMin || 30} min`,
        value: `Quiero ${s.name}`
      }))
    };
  } else if (!effectiveStaff && config.staff.length > 1) {
    const staffWithSlots = availability.staffAvailability.filter((s) => s.slots.length > 0);
    interactiveOptions = {
      type: staffWithSlots.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Elegir especialista',
      sectionTitle: 'Especialistas',
      items: staffWithSlots.slice(0, 10).map((s) => ({
        id: `staff_${s.staffId}`,
        title: s.staffName.slice(0, 24),
        description: `${s.slots.length} horarios libres`,
        value: `Con ${s.staffName}`
      }))
    };
  } else if (staffAvailEntry && staffAvailEntry.slots.length > 0) {
    interactiveOptions = {
      type: 'list',
      buttonLabel: 'Elegir horario',
      sectionTitle: `Libres ${targetDate.slice(5)}`,
      items: staffAvailEntry.slots.slice(0, 10).map((slot) => ({
        id: `slot_${targetDate}_${slot}`,
        title: slot,
        description: `${staffAvailEntry.staffName} · ${matchedService?.name || 'Cita'}`,
        value: `A las ${slot} el ${targetDate} con ${staffAvailEntry.staffName}`
      }))
    };
  }

  try {
    const reply = await AgentAIClient.generateText({
      botConfig,
      operation: 'booking',
      prompt,
      userId: session?.metadata?.userId || userContact?.userId || 'system',
      resourceType: 'bot'
    });
    return {
      reply,
      action: 'BOOKING_AVAILABILITY',
      actionData: { date: targetDate, availability, pendingBooking: updatedDraft },
      interactiveOptions
    };
  } catch (err) {
    return {
      reply: `Con gusto te ayudo a agendar en *${bot.name}*. ¿Qué servicio deseas, con qué especialista y para qué fecha y hora?`,
      action: 'BOOKING_AVAILABILITY',
      actionData: { date: targetDate },
      interactiveOptions
    };
  }
}

module.exports = { handleBooking };
