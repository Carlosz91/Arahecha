// Notifications control (Alertas tab). All dynamic text via textContent.
import { getPushUiState, readEnvironment, enablePush, disablePush } from './push.js';
import { getCityById } from './cities.js';

const $ = (id) => document.getElementById(id);
const cityName = (id) => getCityById(id)?.name;

/**
 * @param {() => string|null} getSelectedCityId current city id from the app ("geo" for geolocation)
 * @returns {() => void} refresh function to call whenever the selected city changes
 */
export function setupPushControl(getSelectedCityId) {
  const msg = $('push-message');
  const enableBtn = $('push-enable');
  const disableBtn = $('push-disable');
  const note = $('push-note');
  let busy = false;

  function render() {
    const st = getPushUiState({ ...readEnvironment(), selectedCityId: getSelectedCityId() }, cityName);
    msg.textContent = st.message;
    enableBtn.textContent = st.enableLabel;
    disableBtn.textContent = st.disableLabel;
    enableBtn.hidden = !st.canEnable && !['inactive', 'active-other'].includes(st.kind);
    enableBtn.disabled = busy || !st.canEnable;
    disableBtn.hidden = !st.canDisable;
    disableBtn.disabled = busy;
    $('push-control').dataset.state = st.kind;
  }

  async function run(action, okNote) {
    busy = true;
    note.textContent = '';
    render();
    try {
      await action();
      note.textContent = okNote;
    } catch (err) {
      const denied = String(err?.message).startsWith('permission');
      note.textContent = denied
        ? 'No se concedió el permiso de notificaciones.'
        : 'No se pudo completar la operación. Intente de nuevo más tarde.';
    } finally {
      busy = false;
      render();
    }
  }

  enableBtn.addEventListener('click', () => {
    const id = getSelectedCityId();
    run(() => enablePush(id), 'Avisos activados.');
  });
  disableBtn.addEventListener('click', () => run(disablePush, 'Avisos desactivados.'));
  render();
  return render;
}
