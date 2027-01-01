// src/services/BookingFlowService.js
/**
 * Motor determinístico híbrido de citas y agenda (0ms / $0 tokens en pasos guiados).
 *
 * Permite que cualquier bot con capability `appointments` (incluidos planes sin IA
 * como Starter `basic_flows` con `aiConfig.mode === 'off'`) pueda:
 * - Listar servicios con precios/duraciones reales
 * - Elegir servicio, especialista, fecha y horario libre real en DynamoDB
 * - Confirmar atómicamente multi-slot o cancelar citas existentes
 *
 * Comparte el mismo borrador `session.metadata.pendingBooking` con `bookingHandler.js`
 * y `IntentRouter.js` para operar sin fricción en modo `hybrid`.
 */
const BookingService = require('./BookingService');
const ChatSessionRepository = require('../repositories/ChatSessionRepository');
const { nowColombiaISO } = require('../utils/time');

const normalizeText = (str = '') =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

function addDaysToDate(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function resolveBookingProfile(bot = {}) {
  const cfg = bot?.bookingConfig || {};
  const flowCfg = cfg.bookingFlow || {};
  const term = cfg.terminology || {};

  return {
    enabled: flowCfg.enabled !== false,
    forceInFullAI: Boolean(flowCfg.forceInFullAI),
    prioritizeFeatured: flowCfg.prioritizeFeatured !== false,
    dateOptionsCount: Math.min(7, Math.max(2, Number(flowCfg.dateOptionsCount) || 3)),
    maxSlotsShown: Math.min(10, Math.max(3, Number(flowCfg.maxSlotsShown) || 10)),
    locale: cfg.locale || flowCfg.locale || 'es-CO',
    currencySymbol: cfg.currencySymbol || flowCfg.currencySymbol || '$',
    specialistLabel: term.specialistLabel || 'especialista',
    specialistPlural: term.specialistPlural || 'especialistas',
    serviceLabel: term.serviceLabel || 'servicio',
    servicePlural: term.servicePlural || 'servicios',
    appointmentLabel: term.appointmentLabel || 'cita',
    messages: flowCfg.messages || {}
  };
}

function formatPrice(value = 0, profile) {
  const n = Number(value) || 0;
  return `${profile.currencySymbol}${n.toLocaleString(profile.locale)}`;
}

class BookingFlowService {
  static resolveProfile(bot = {}) {
    return resolveBookingProfile(bot);
  }

  static selectChatServices(allServices = [], profile = {}) {
    const active = (allServices || []).filter((s) => s && s.active !== false);
    const featured =
      profile.prioritizeFeatured !== false ? active.filter((s) => Boolean(s.featured)) : [];
    const list = (featured.length > 0 ? featured : active).sort(
      (a, b) =>
        (Number(b.priority) || 0) - (Number(a.priority) || 0) ||
        String(a.name || '').localeCompare(String(b.name || ''))
    );
    return {
      list,
      allActive: active,
      isFilteredByFeatured: featured.length > 0 && featured.length < active.length
    };
  }

  static async saveDraft(sessionId, draft) {
    if (!sessionId) return;
    await ChatSessionRepository.updateMetadata(sessionId, { pendingBooking: draft }).catch(() => {});
  }

  static buildMenuResponse(bot, profile, introOverride = null) {
    const content =
      introOverride ||
      profile.messages.welcome ||
      bot.branding?.welcomeMessage ||
      `¡Hola! Bienvenido a *${bot.name}* 👋\n\nUsa los botones para ver nuestros ${profile.servicePlural} o agendar tu ${profile.appointmentLabel} en segundos.`;

    return {
      reply: content,
      action: 'BOOKING_FLOW_MENU',
      actionData: { step: 'MENU' },
      interactiveOptions: {
        type: 'buttons',
        buttonLabel: 'Opciones',
        items: [
          { id: 'bk:start', title: `📅 Agendar ${profile.appointmentLabel}`.slice(0, 20), value: `Quiero agendar una ${profile.appointmentLabel}` },
          { id: 'bk:services', title: `📋 Ver ${profile.servicePlural}`.slice(0, 20), value: `Ver ${profile.servicePlural} y precios` },
          { id: 'bk:cancel_appt', title: `❌ Cancelar ${profile.appointmentLabel}`.slice(0, 20), value: `Quiero cancelar mi ${profile.appointmentLabel}` }
        ]
      }
    };
  }

  static buildDateButtons(today, count = 3) {
    const labels = ['Hoy', 'Mañana', 'Pasado mañana'];
    const items = [];
    for (let i = 0; i < count; i++) {
      const d = addDaysToDate(today, i);
      const title = i < labels.length ? `${labels[i]} (${d.slice(5)})` : `Día ${d.slice(5)}`;
      items.push({
        id: `bk:date:${d}`,
        title: title.slice(0, count <= 3 ? 20 : 24),
        value: `Ver horarios para el ${d}`
      });
    }
    return {
      type: items.length <= 3 ? 'buttons' : 'list',
      buttonLabel: 'Elegir fecha',
      sectionTitle: 'Fechas próximas',
      items
    };
  }

  /**
   * Avanza por los pasos deterministas de reserva:
   * servicio -> especialista -> fecha -> horario libre -> nombre -> confirmación.
   */
  static async advanceStep({ bot, config, profile, draft, sessionId, prefixText = '' }) {
    const today = nowColombiaISO().slice(0, 10);

    // 1. Servicio
    if (!draft.serviceId) {
      if (config.services.length === 0) {
        return {
          reply:
            profile.messages.noServices ||
            `Aún no hay ${profile.servicePlural} configurados en *${bot.name}*.`,
          action: 'BOOKING_FLOW_NO_SERVICES',
          actionData: {}
        };
      }
      if (config.services.length === 1) {
        draft.serviceId = config.services[0].id;
        draft.serviceName = config.services[0].name;
      } else {
        const { list: displayServices, isFilteredByFeatured } = this.selectChatServices(
          config.services,
          profile
        );
        const extraHint = isFilteredByFeatured
          ? `\n\n_Solo los marcados con ⭐ salen en esta lista directa; si buscas otro ${profile.serviceLabel}, escríbeme su nombre._`
          : '';
        draft.step = 'PICK_SERVICE';
        await this.saveDraft(sessionId, draft);
        return {
          reply: `${prefixText ? `${prefixText}\n\n` : ''}Elige el *${profile.serviceLabel}* que deseas agendar en *${bot.name}*:${extraHint}`,
          action: 'BOOKING_FLOW_PICK_SERVICE',
          actionData: { step: 'PICK_SERVICE', isFilteredByFeatured },
          interactiveOptions: {
            type: displayServices.length <= 3 ? 'buttons' : 'list',
            buttonLabel: `Elegir ${profile.serviceLabel}`.slice(0, 20),
            sectionTitle: isFilteredByFeatured
              ? `⭐ ${profile.servicePlural}`.slice(0, 24)
              : profile.servicePlural.slice(0, 24),
            items: displayServices.slice(0, 10).map((s) => ({
              id: `bk:srv:${s.id}`,
              title: String(s.name).slice(0, displayServices.length <= 3 ? 20 : 24),
              description: `${formatPrice(s.price, profile)} · ${s.durationMin || 30} min`,
              value: `Quiero ${s.name}`
            }))
          }
        };
      }
    }

    // 2. Especialista
    if (!draft.staffId) {
      if (config.staff.length === 0) {
        return {
          reply: `Aún no hay ${profile.specialistPlural} disponibles en *${bot.name}*.`,
          action: 'BOOKING_FLOW_NO_STAFF',
          actionData: {}
        };
      }
      if (config.staff.length === 1) {
        draft.staffId = config.staff[0].id;
        draft.staffName = config.staff[0].name;
      } else {
        draft.step = 'PICK_STAFF';
        await this.saveDraft(sessionId, draft);
        return {
          reply: `${prefixText ? `${prefixText}\n\n` : ''}¿Con qué *${profile.specialistLabel}* prefieres tu ${profile.appointmentLabel} de *${draft.serviceName}*?`,
          action: 'BOOKING_FLOW_PICK_STAFF',
          actionData: { step: 'PICK_STAFF' },
          interactiveOptions: {
            type: config.staff.length <= 3 ? 'buttons' : 'list',
            buttonLabel: `Elegir ${profile.specialistLabel}`.slice(0, 20),
            sectionTitle: profile.specialistPlural.slice(0, 24),
            items: config.staff.slice(0, 10).map((st) => ({
              id: `bk:staff:${st.id}`,
              title: String(st.name).slice(0, config.staff.length <= 3 ? 20 : 24),
              value: `Con ${st.name}`
            }))
          }
        };
      }
    }

    // 3. Fecha
    if (!draft.date) {
      draft.step = 'PICK_DATE';
      await this.saveDraft(sessionId, draft);
      return {
        reply: `${prefixText ? `${prefixText}\n\n` : ''}¿Para qué *fecha* deseas agendar *${draft.serviceName}* con *${draft.staffName}*?\n\n_(Puedes tocar un botón o escribir una fecha YYYY-MM-DD)_`,
        action: 'BOOKING_FLOW_PICK_DATE',
        actionData: { step: 'PICK_DATE' },
        interactiveOptions: this.buildDateButtons(today, profile.dateOptionsCount)
      };
    }

    // 4. Horario disponible real en DynamoDB
    if (!draft.time) {
      const avail = await BookingService.getAvailableSlots(bot, draft.date, {
        staffId: draft.staffId,
        serviceId: draft.serviceId
      });

      const staffEntry = avail.staffAvailability.find((s) => s.staffId === draft.staffId) || avail.staffAvailability[0];
      const freeSlots = !avail.isClosed && staffEntry ? staffEntry.slots : [];

      if (avail.isClosed || freeSlots.length === 0) {
        const reason = avail.isClosed
          ? `Ese día estamos cerrados (${avail.closedReason}).`
          : `No hay horarios libres con *${draft.staffName}* el *${draft.date}*.`;
        const nextDateBase = addDaysToDate(draft.date, 1);
        draft.date = null;
        draft.step = 'PICK_DATE';
        await this.saveDraft(sessionId, draft);
        return {
          reply: `${reason} Elige otra fecha:`,
          action: 'BOOKING_FLOW_NO_SLOTS',
          actionData: { step: 'PICK_DATE' },
          interactiveOptions: this.buildDateButtons(nextDateBase, profile.dateOptionsCount)
        };
      }

      draft.step = 'PICK_SLOT';
      await this.saveDraft(sessionId, draft);
      return {
        reply: `${prefixText ? `${prefixText}\n\n` : ''}Estos son los horarios disponibles con *${draft.staffName}* el *${draft.date}* para *${draft.serviceName}*:`,
        action: 'BOOKING_FLOW_PICK_SLOT',
        actionData: { step: 'PICK_SLOT', date: draft.date, slotsCount: freeSlots.length },
        interactiveOptions: {
          type: freeSlots.length <= 3 ? 'buttons' : 'list',
          buttonLabel: 'Elegir horario',
          sectionTitle: `Libres ${draft.date.slice(5)}`,
          items: freeSlots.slice(0, profile.maxSlotsShown).map((slot) => ({
            id: `bk:slot:${draft.date}|${slot}`,
            title: slot,
            description: `${draft.staffName} · ${draft.serviceName}`,
            value: `A las ${slot} el ${draft.date} con ${draft.staffName}`
          }))
        }
      };
    }

    // 5. Nombre del cliente
    if (!draft.customerName || draft.customerName === 'Visitante Demo') {
      draft.step = 'ASK_NAME';
      await this.saveDraft(sessionId, draft);
      return {
        reply: `${prefixText ? `${prefixText}\n\n` : ''}Por último, escribe tu *nombre completo* para confirmar la ${profile.appointmentLabel}:`,
        action: 'BOOKING_FLOW_ASK_NAME',
        actionData: { step: 'ASK_NAME' }
      };
    }

    // 6. Resumen y confirmación
    draft.step = 'CONFIRM';
    await this.saveDraft(sessionId, draft);
    const serviceObj = BookingService.findService(bot, draft.serviceId || draft.serviceName);
    const priceLine = serviceObj?.price ? ` (${formatPrice(serviceObj.price, profile)})` : '';

    return {
      reply: `Revisa y confirma tu *${profile.appointmentLabel}* en *${bot.name}*:\n\n• *${profile.serviceLabel[0].toUpperCase()}${profile.serviceLabel.slice(1)}:* ${draft.serviceName}${priceLine}\n• *${profile.specialistLabel[0].toUpperCase()}${profile.specialistLabel.slice(1)}:* ${draft.staffName}\n• *Fecha:* ${draft.date}\n• *Hora:* ${draft.time}\n• *Cliente:* ${draft.customerName}`,
      action: 'BOOKING_FLOW_CONFIRM',
      actionData: { step: 'CONFIRM', pendingBooking: draft },
      interactiveOptions: {
        type: 'buttons',
        buttonLabel: 'Confirmar cita',
        items: [
          { id: 'bk:confirm', title: '✅ Confirmar', value: 'Sí, confirmar la cita' },
          { id: 'bk:change_time', title: '🕒 Cambiar hora', value: 'Prefiero otra hora' },
          { id: 'bk:clear', title: '🗑️ Cancelar', value: 'Cancelar proceso' }
        ]
      }
    };
  }

  /**
   * Intenta resolver el mensaje en el flujo guiado de citas (0 tokens IA).
   * Devuelve `null` para preguntas abiertas cuando el bot tiene IA activa.
   */
  static async tryHandle({
    message,
    bot,
    session,
    userContact,
    channel,
    sessionId,
    interactiveReplyId = ''
  }) {
    const profile = resolveBookingProfile(bot);
    if (!profile.enabled) return null;

    const config = BookingService.getBookingConfig(bot);
    const saved = session?.metadata?.pendingBooking || {};
    const draft = {
      bookingAction: 'book',
      step: saved.step || 'MENU',
      serviceId: saved.serviceId || null,
      serviceName: saved.serviceName || null,
      staffId: saved.staffId || null,
      staffName: saved.staffName || null,
      date: saved.date || null,
      time: saved.time || null,
      customerName: saved.customerName || session?.leadData?.name || userContact?.name || '',
      customerPhone: saved.customerPhone || session?.leadData?.phone || userContact?.phone || ''
    };

    const replyId = String(interactiveReplyId || '').trim();
    const rawText = String(message || '').trim();
    const norm = normalizeText(rawText);

    // Si es una pregunta abierta fuera de un botón `bk:*`, dejar pasar a la IA
    if (!replyId.startsWith('bk:') && rawText.includes('?')) {
      return null;
    }

    const isSimpleGreeting =
      /^((hola|holi|holaa+|buenas|buen dia|buenos dias|buenas tardes|buenas noches|hey|hi|hello|saludos)[\s,!?.¡¿]*){1,3}$/i.test(
        norm
      );

    // 1. Menú principal de citas (solo en saludo limpio sin borrador activo, o comando explícito)
    if (
      replyId === 'bk:menu' ||
      (isSimpleGreeting && draft.step === 'MENU' && !draft.serviceId && !draft.date && !(bot.capabilities || []).includes('catalog'))
    ) {
      await this.saveDraft(sessionId, { ...draft, step: 'MENU' });
      return this.buildMenuResponse(bot, profile);
    }

    // 2. Ver servicios y precios
    if (
      replyId === 'bk:services' ||
      norm === 'ver servicios' ||
      norm === 'ver servicios y precios' ||
      norm === 'servicios'
    ) {
      if (config.services.length === 0) {
        return {
          reply: profile.messages.noServices || `Aún no hay ${profile.servicePlural} publicados en *${bot.name}*.`,
          action: 'BOOKING_FLOW_SERVICES',
          actionData: { count: 0 }
        };
      }
      const { list: displayServices, isFilteredByFeatured } = this.selectChatServices(
        config.services,
        profile
      );
      const listText = displayServices
        .map((s) => `• *${s.name}* — ${formatPrice(s.price, profile)} _(${s.durationMin || 30} min)_`)
        .join('\n');
      const featuredNote = isFilteredByFeatured
        ? `\n\n_Solo los marcados con ⭐ salen en esta lista directa; el resto sigue disponible si preguntas por su nombre._`
        : '';
      return {
        reply: `Estos son nuestros ${isFilteredByFeatured ? `${profile.servicePlural} destacados ⭐` : profile.servicePlural} en *${bot.name}*:\n\n${listText}${featuredNote}\n\n¿Deseas agendar una ${profile.appointmentLabel}?`,
        action: 'BOOKING_FLOW_SERVICES',
        actionData: { count: displayServices.length, total: config.services.length, isFilteredByFeatured },
        interactiveOptions: {
          type: 'buttons',
          buttonLabel: 'Opciones',
          items: [
            { id: 'bk:start', title: `📅 Agendar ${profile.appointmentLabel}`.slice(0, 20), value: 'Quiero agendar una cita' },
            { id: 'bk:menu', title: 'Menú principal', value: 'Menú principal' }
          ]
        }
      };
    }

    // 3. Limpiar proceso
    if (replyId === 'bk:clear') {
      await this.saveDraft(sessionId, null);
      return this.buildMenuResponse(bot, profile, 'Proceso reiniciado. ¿Qué deseas hacer ahora?');
    }

    // 4. Cancelar una cita ya agendada
    if (replyId === 'bk:cancel_appt') {
      if (!draft.customerPhone) {
        return {
          reply: `Para ubicar y cancelar tu ${profile.appointmentLabel}, indícame el número de teléfono o WhatsApp con el que la agendaste.`,
          action: 'BOOKING_CANCEL_NEED_PHONE',
          actionData: {}
        };
      }
      const upcoming = await BookingService.getUpcomingAppointmentsByPhone(bot.botId, draft.customerPhone);
      if (upcoming.length === 0) {
        return {
          reply: `No encontré ${profile.appointmentLabel}s activas próximas asociadas a tu número en *${bot.name}*.`,
          action: 'BOOKING_NONE_FOUND',
          actionData: {},
          interactiveOptions: {
            type: 'buttons',
            items: [{ id: 'bk:start', title: `📅 Agendar ${profile.appointmentLabel}`.slice(0, 20), value: 'Quiero agendar' }]
          }
        };
      }
      const target = upcoming[0];
      await BookingService.cancelAppointment(bot, {
        date: target.date,
        sk: target.sk,
        reason: message,
        channel,
        sessionId
      });
      await this.saveDraft(sessionId, null);
      return {
        reply:
          profile.messages.cancelled ||
          `✅ Tu ${profile.appointmentLabel} *#${target.appointmentId}* (*${target.serviceName}* con *${target.staffName}* el *${target.date}* a las *${target.time}*) fue *cancelada* y el horario quedó liberado.`,
        action: 'BOOKING_CANCELLED',
        actionData: { appointment: target }
      };
    }

    // 5. Iniciar reserva
    if (
      replyId === 'bk:start' ||
      norm === 'agendar' ||
      norm === 'agendar cita' ||
      norm === 'agendar una cita' ||
      norm === 'quiero agendar una cita'
    ) {
      const fresh = {
        bookingAction: 'book',
        step: 'START',
        serviceId: null,
        serviceName: null,
        staffId: null,
        staffName: null,
        date: null,
        time: null,
        customerName: draft.customerName,
        customerPhone: draft.customerPhone
      };
      return this.advanceStep({ bot, config, profile, draft: fresh, sessionId });
    }

    // 6. Selección de servicio
    if (replyId.startsWith('bk:srv:') || replyId.startsWith('srv_') || draft.step === 'PICK_SERVICE') {
      const needle = replyId.startsWith('bk:srv:')
        ? replyId.replace('bk:srv:', '')
        : replyId.startsWith('srv_')
        ? replyId.replace('srv_', '')
        : rawText;
      const srv = BookingService.findService(bot, needle);
      if (srv) {
        draft.serviceId = srv.id;
        draft.serviceName = srv.name;
        return this.advanceStep({ bot, config, profile, draft, sessionId, prefixText: `✅ Elegiste *${srv.name}*.` });
      }
    }

    // 7. Selección de especialista
    if (replyId.startsWith('bk:staff:') || replyId.startsWith('staff_') || draft.step === 'PICK_STAFF') {
      const needle = replyId.startsWith('bk:staff:')
        ? replyId.replace('bk:staff:', '')
        : replyId.startsWith('staff_')
        ? replyId.replace('staff_', '')
        : rawText;
      const st = BookingService.findStaff(bot, needle);
      if (st) {
        draft.staffId = st.id;
        draft.staffName = st.name;
        return this.advanceStep({ bot, config, profile, draft, sessionId, prefixText: `✅ Con *${st.name}*.` });
      }
    }

    // 8. Selección de fecha
    if (replyId.startsWith('bk:date:') || replyId.startsWith('date_') || draft.step === 'PICK_DATE') {
      const candidate = replyId.startsWith('bk:date:')
        ? replyId.replace('bk:date:', '')
        : replyId.startsWith('date_')
        ? replyId.replace('date_', '')
        : rawText;
      const dateMatch = candidate.match(/\b(\d{4}-\d{2}-\d{2})\b/);
      let resolvedDate = dateMatch ? dateMatch[1] : null;
      if (!resolvedDate) {
        const today = nowColombiaISO().slice(0, 10);
        if (norm.includes('hoy')) resolvedDate = today;
        else if (norm.includes('pasado')) resolvedDate = addDaysToDate(today, 2);
        else if (norm.includes('manana')) resolvedDate = addDaysToDate(today, 1);
      }
      if (resolvedDate) {
        draft.date = resolvedDate;
        draft.time = null;
        return this.advanceStep({ bot, config, profile, draft, sessionId });
      }
    }

    // 9. Selección de horario / cambiar hora
    if (replyId === 'bk:change_time' || replyId === 'change_time') {
      draft.time = null;
      return this.advanceStep({ bot, config, profile, draft, sessionId });
    }

    if (replyId.startsWith('bk:slot:') || replyId.startsWith('slot_') || draft.step === 'PICK_SLOT') {
      let chosenDate = draft.date;
      let chosenTime = null;

      if (replyId.startsWith('bk:slot:')) {
        const [d, t] = replyId.replace('bk:slot:', '').split('|');
        if (d) chosenDate = d;
        if (t) chosenTime = t;
      } else if (replyId.startsWith('slot_')) {
        const parts = replyId.split('_');
        if (parts[1]) chosenDate = parts[1];
        if (parts[2]) chosenTime = parts[2];
      } else {
        const timeMatch = rawText.match(/\b(\d{1,2}:\d{2})\b/);
        if (timeMatch) chosenTime = timeMatch[1].padStart(5, '0');
      }

      if (chosenDate && chosenTime) {
        draft.date = chosenDate;
        draft.time = chosenTime;
        return this.advanceStep({ bot, config, profile, draft, sessionId });
      }
    }

    // 10. Capturar nombre del cliente
    if (draft.step === 'ASK_NAME' && rawText.length >= 2) {
      draft.customerName = rawText;
      return this.advanceStep({ bot, config, profile, draft, sessionId });
    }

    // 11. Confirmar reserva atómica en DynamoDB
    if (
      draft.step === 'CONFIRM' &&
      (replyId === 'bk:confirm' ||
        replyId === 'confirm_yes' ||
        /^(si|sí|confirmo|confirmar|dale|listo|ok|perfecto)[!.,\s]*$/i.test(norm))
    ) {
      if (!draft.date || !draft.time || !draft.staffId || !draft.serviceId) return null;
      try {
        const booked = await BookingService.bookAppointment(bot, {
          date: draft.date,
          time: draft.time,
          staffId: draft.staffId,
          staffName: draft.staffName,
          serviceId: draft.serviceId,
          serviceName: draft.serviceName,
          customerName: draft.customerName || 'Cliente',
          customerPhone: draft.customerPhone,
          notes: '',
          channel,
          sessionId
        });

        await this.saveDraft(sessionId, null);
        const priceText = booked.price > 0 ? ` (${formatPrice(booked.price, profile)})` : '';

        return {
          reply:
            profile.messages.confirmed ||
            `✅ *¡${profile.appointmentLabel[0].toUpperCase()}${profile.appointmentLabel.slice(1)} confirmada en ${bot.name}!*\n\n• *Código:* #${booked.appointmentId}\n• *${profile.serviceLabel[0].toUpperCase()}${profile.serviceLabel.slice(1)}:* ${booked.serviceName}${priceText}\n• *${profile.specialistLabel[0].toUpperCase()}${profile.specialistLabel.slice(1)}:* ${booked.staffName}\n• *Fecha:* ${booked.date}\n• *Hora:* ${booked.time}\n• *Cliente:* ${booked.customerName}\n\nTe esperamos. Si necesitas cancelar, solo escríbenos por aquí.`,
          action: 'BOOKING_CONFIRMED',
          actionData: { appointment: booked },
          interactiveOptions: {
            type: 'buttons',
            items: [{ id: 'bk:menu', title: 'Menú principal', value: 'Menú principal' }]
          }
        };
      } catch (bookErr) {
        if (bookErr.code === 'SLOT_UNAVAILABLE' || bookErr.code === 'SLOT_CONFLICT') {
          draft.time = null;
          await this.saveDraft(sessionId, draft);
          return this.advanceStep({
            bot,
            config,
            profile,
            draft,
            sessionId,
            prefixText: `Lo siento, ${bookErr.message}`
          });
        }
        throw bookErr;
      }
    }

    return null;
  }
}

module.exports = BookingFlowService;
