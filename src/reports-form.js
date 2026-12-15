// "Reportar" dialog: native <dialog> (focus trap, Esc, focus restore), all text via textContent.
import { el } from './ui.js';
import {
  REPORT_TYPES,
  TYPE_IDS,
  SEVERITIES,
  NOTE_MAX,
  validateReportInput,
  sanitizeNote,
  insideParaguay,
  VALIDATION_MESSAGES,
} from './reports-logic.js';
import { addBasemap } from './reports-map.js';

const GEO_MESSAGES = {
  1: 'Permiso de ubicación denegado. Puede marcar el punto en el mapa o usar el centro de la ciudad.',
  2: 'No se pudo determinar su ubicación. Puede marcar el punto en el mapa.',
  3: 'Se agotó el tiempo para obtener la ubicación. Intente de nuevo o marque el punto en el mapa.',
};

// Opens the dialog. Resolves nothing; calls onSubmitted(report) after a successful create.
export function openReportForm({ store, location, defaultType = null, onSubmitted, restoreFocusTo = null }) {
  const L = window.L;
  const form = { coords: null, pinCoords: null, mode: 'city', pin: null, map: null, submitting: false };
  const cityCoords = { lat: location.lat, lon: location.lon };
  form.coords = cityCoords;

  const typeRadios = Object.entries(REPORT_TYPES).map(([id, t], i) =>
    el('label', { class: 'rf-choice' }, [
      el('input', { type: 'radio', name: 'rf-type', value: id, checked: defaultType ? defaultType === id : TYPE_IDS.length === 1, required: i === 0 }),
      el('span', { text: `${t.emoji} ${t.label}` }),
    ]),
  );
  const sevRadios = [{ value: '', label: 'Sin indicar' }, ...SEVERITIES].map((s, i) =>
    el('label', { class: 'rf-choice' }, [
      el('input', { type: 'radio', name: 'rf-severity', value: String(s.value), checked: i === 0 }),
      el('span', { text: s.label }),
    ]),
  );
  const noteInput = el('textarea', { id: 'rf-note', name: 'note', rows: '3', autocomplete: 'off', 'aria-describedby': 'rf-note-count rf-note-error' });
  const noteCount = el('p', { id: 'rf-note-count', class: 'muted rf-count', text: `0/${NOTE_MAX}` });
  const typeErr = el('p', { id: 'rf-type-error', class: 'rf-error', hidden: true });
  const noteErr = el('p', { id: 'rf-note-error', class: 'rf-error', hidden: true });
  const locErr = el('p', { id: 'rf-loc-error', class: 'rf-error', hidden: true });
  const formErr = el('p', { id: 'rf-form-error', class: 'banner banner-error', role: 'alert', hidden: true });
  const locSummary = el('p', { id: 'rf-loc-summary', class: 'rf-loc-summary', role: 'status' });
  const miniMap = el('div', { id: 'rf-map', class: 'rf-map', role: 'application', 'aria-label': 'Mapa para marcar la ubicación del reporte. Toque para colocar el pin.', hidden: true });
  const cancelBtn = el('button', { type: 'button', class: 'btn-secondary', text: 'Cancelar' });
  const submitBtn = el('button', { type: 'submit', class: 'btn-primary', text: 'Enviar reporte' });

  const locOptions = [
    { id: 'city', label: `Centro de ${location.name} (ubicación aproximada)` },
    { id: 'gps', label: 'Usar mi ubicación actual' },
    { id: 'map', label: 'Marcar en el mapa' },
  ];
  const locRadios = locOptions.map((o) =>
    el('label', { class: 'rf-choice' }, [
      el('input', { type: 'radio', name: 'rf-loc', value: o.id, checked: o.id === 'city', disabled: o.id === 'gps' && !('geolocation' in navigator) ? true : o.id === 'map' && !L }),
      el('span', { text: o.label }),
    ]),
  );

  const formEl = el('form', { class: 'rf', novalidate: true, method: 'dialog' }, [
    el('h3', { id: 'rf-title', text: 'Nuevo reporte de raudal' }),
    el('fieldset', {}, [el('legend', { text: 'Tipo de reporte' }), el('div', { class: 'rf-choices' }, typeRadios), typeErr]),
    el('fieldset', {}, [el('legend', { text: 'Gravedad (opcional)' }), el('div', { class: 'rf-choices' }, sevRadios)]),
    el('div', { class: 'rf-field' }, [el('label', { for: 'rf-note', text: 'Nota (opcional, máximo 140 caracteres)' }), noteInput, noteCount, noteErr]),
    el('fieldset', {}, [el('legend', { text: 'Ubicación' }), el('div', { class: 'rf-choices rf-choices-col' }, locRadios), locSummary, miniMap, locErr]),
    formErr,
    el('div', { class: 'rf-actions' }, [cancelBtn, submitBtn]),
  ]);

  const dialog = el('dialog', { class: 'rf-dialog', 'aria-labelledby': 'rf-title' }, [formEl]);
  document.body.append(dialog);

  const radioVal = (name) => formEl.querySelector(`input[name="${name}"]:checked`)?.value ?? null;
  const showErr = (node, msg) => {
    node.hidden = !msg;
    node.textContent = msg ?? '';
  };
  const clearErrors = () => {
    for (const n of [typeErr, noteErr, locErr, formErr]) showErr(n, null);
    for (const n of formEl.querySelectorAll('[aria-invalid]')) n.removeAttribute('aria-invalid');
  };

  function updateSummary(extra = '') {
    const c = form.coords;
    let text;
    if (form.mode === 'city') text = `Se usará el centro de ${location.name}: la ubicación es aproximada.`;
    else if (!c) text = extra || 'Todavía no hay una ubicación elegida.';
    else if (form.mode === 'gps') text = `Ubicación actual obtenida (${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}).${extra ? ' ' + extra : ''}`;
    else text = `Punto marcado en el mapa (${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}). Se guarda con unos 100 m de precisión.`;
    if (c && !insideParaguay(c.lat, c.lon)) text += ' Esta ubicación está fuera de Paraguay.';
    locSummary.textContent = text;
  }

  function setMapPin(lat, lon) {
    form.coords = { lat, lon };
    form.pinCoords = form.coords;
    if (form.map) {
      if (!form.pin) {
        const icon = L.divIcon({ className: 'radar-pin', html: el('span', { 'aria-hidden': 'true', text: '📍' }), iconSize: [28, 28], iconAnchor: [14, 26] });
        form.pin = L.marker([lat, lon], { icon, keyboard: false, interactive: false }).addTo(form.map);
      }
      else form.pin.setLatLng([lat, lon]);
    }
    updateSummary();
  }

  function ensureMiniMap() {
    if (form.map || !L) return;
    form.map = L.map(miniMap, {
      center: [cityCoords.lat, cityCoords.lon],
      zoom: 12,
      minZoom: 5,
      maxZoom: 16,
    });
    addBasemap(L, form.map, 16);
    form.map.on('click', (e) => setMapPin(e.latlng.lat, e.latlng.lng));
  }

  function onModeChange(mode) {
    form.mode = mode;
    showErr(locErr, null);
    miniMap.hidden = mode !== 'map';
    if (mode === 'city') {
      form.coords = cityCoords;
      updateSummary();
    } else if (mode === 'map') {
      form.coords = form.pinCoords ?? cityCoords;
      ensureMiniMap();
      if (form.map) {
        setMapPin(form.coords.lat, form.coords.lon);
        // The container was hidden until now: re-measure it, then center on the pin.
        setTimeout(() => {
          form.map?.invalidateSize({ pan: false });
          form.map?.setView([form.coords.lat, form.coords.lon], form.map.getZoom(), { animate: false });
        }, 0);
      }
    } else {
      form.coords = null;
      updateSummary('Obteniendo ubicación…');
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (form.mode !== 'gps') return;
          form.coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          updateSummary();
        },
        (err) => {
          if (form.mode !== 'gps') return;
          updateSummary(GEO_MESSAGES[err.code] ?? 'No se pudo obtener la ubicación.');
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 },
      );
    }
  }

  function updateCount() {
    const n = (sanitizeNote(noteInput.value) ?? '').length;
    noteCount.textContent = n > NOTE_MAX ? `${n}/${NOTE_MAX}: se pasó por ${n - NOTE_MAX} caracteres` : `${n}/${NOTE_MAX}`;
    noteCount.classList.toggle('rf-count-over', n > NOTE_MAX);
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  dialog.addEventListener('close', () => {
    form.map?.remove();
    form.map = null;
    dialog.remove();
    (restoreFocusTo && document.contains(restoreFocusTo) ? restoreFocusTo : null)?.focus();
  });
  cancelBtn.addEventListener('click', close);
  noteInput.addEventListener('input', updateCount);
  for (const r of formEl.querySelectorAll('input[name="rf-loc"]')) r.addEventListener('change', () => r.checked && onModeChange(r.value));
  // Do not let the dialog close while a request is in flight.
  dialog.addEventListener('cancel', (e) => form.submitting && e.preventDefault());

  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.submitting) return;
    clearErrors();
    const result = validateReportInput({
      type: radioVal('rf-type'),
      severity: radioVal('rf-severity') || null,
      note: noteInput.value,
      lat: form.coords?.lat,
      lon: form.coords?.lon,
    });
    if (!result.ok) {
      const { type, note, location: loc, severity, form: f } = result.errors;
      let first = null;
      if (type) (showErr(typeErr, VALIDATION_MESSAGES[type]), (first ??= formEl.querySelector('input[name="rf-type"]')));
      if (note) (showErr(noteErr, VALIDATION_MESSAGES[note]), noteInput.setAttribute('aria-invalid', 'true'), (first ??= noteInput));
      if (loc) (showErr(locErr, VALIDATION_MESSAGES[loc]), (first ??= formEl.querySelector('input[name="rf-loc"]:checked')));
      if (severity || f) showErr(formErr, VALIDATION_MESSAGES[severity ?? f]);
      first?.focus();
      return;
    }
    if (store.mode === 'supabase' && navigator.onLine === false) {
      showErr(formErr, 'Sin conexión. Enviar reportes necesita internet.');
      return;
    }
    form.submitting = true;
    submitBtn.disabled = true;
    cancelBtn.disabled = true;
    submitBtn.textContent = 'Enviando…';
    try {
      const report = await store.create({ ...result.value, city_id: location.id && location.id !== 'geo' ? location.id : null });
      form.submitting = false;
      close();
      onSubmitted?.(report);
    } catch (err) {
      form.submitting = false;
      submitBtn.disabled = false;
      cancelBtn.disabled = false;
      submitBtn.textContent = 'Enviar reporte';
      showErr(formErr, err?.userMessage ?? 'No se pudo enviar el reporte. Intente de nuevo.');
      formErr.focus?.();
    }
  });

  updateSummary();
  updateCount();
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  formEl.querySelector('input[name="rf-type"]').focus();
  return { close };
}

// Small confirmation prompt (native <dialog>). Resolves true only on "confirm".
export function confirmDialog({ title, lines, confirmLabel = 'Confirmar', restoreFocusTo = null }) {
  return new Promise((resolve) => {
    let answer = false;
    const cancel = el('button', { type: 'button', class: 'btn-secondary', text: 'Cancelar' });
    const ok = el('button', { type: 'button', class: 'btn-primary', text: confirmLabel });
    const dialog = el('dialog', { class: 'rf-dialog rf-confirm', 'aria-labelledby': 'cf-title' }, [
      el('h3', { id: 'cf-title', text: title }),
      ...lines.map((t) => el('p', { text: t })),
      el('div', { class: 'rf-actions' }, [cancel, ok]),
    ]);
    document.body.append(dialog);
    cancel.addEventListener('click', () => dialog.close());
    ok.addEventListener('click', () => {
      answer = true;
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (restoreFocusTo && document.contains(restoreFocusTo)) restoreFocusTo.focus();
      resolve(answer);
    });
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    cancel.focus();
  });
}
