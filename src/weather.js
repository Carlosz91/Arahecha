// WMO weather code -> Spanish label + emoji icon.
const NAMES = {
  0: ['Despejado', '☀️', '🌙'],
  1: ['Mayormente despejado', '🌤️', '🌙'],
  2: ['Parcialmente nublado', '⛅', '☁️'],
  3: ['Nublado', '☁️', '☁️'],
  45: ['Niebla', '🌫️', '🌫️'],
  48: ['Niebla con escarcha', '🌫️', '🌫️'],
  51: ['Llovizna ligera', '🌦️', '🌧️'],
  53: ['Llovizna moderada', '🌦️', '🌧️'],
  55: ['Llovizna intensa', '🌧️', '🌧️'],
  56: ['Llovizna helada ligera', '🌧️', '🌧️'],
  57: ['Llovizna helada intensa', '🌧️', '🌧️'],
  61: ['Lluvia ligera', '🌦️', '🌧️'],
  63: ['Lluvia moderada', '🌧️', '🌧️'],
  65: ['Lluvia fuerte', '🌧️', '🌧️'],
  66: ['Lluvia helada ligera', '🌧️', '🌧️'],
  67: ['Lluvia helada fuerte', '🌧️', '🌧️'],
  71: ['Nevada ligera', '🌨️', '🌨️'],
  73: ['Nevada moderada', '🌨️', '🌨️'],
  75: ['Nevada fuerte', '❄️', '❄️'],
  77: ['Granos de nieve', '🌨️', '🌨️'],
  80: ['Chubascos ligeros', '🌦️', '🌧️'],
  81: ['Chubascos moderados', '🌧️', '🌧️'],
  82: ['Chubascos violentos', '⛈️', '⛈️'],
  85: ['Chubascos de nieve ligeros', '🌨️', '🌨️'],
  86: ['Chubascos de nieve fuertes', '🌨️', '🌨️'],
  95: ['Tormenta eléctrica', '⛈️', '⛈️'],
  96: ['Tormenta con granizo', '⛈️', '⛈️'],
  99: ['Tormenta con granizo fuerte', '⛈️', '⛈️'],
};

export function describeWeather(code, isNight = false) {
  const entry = NAMES[code];
  if (!entry) return { label: 'Condición desconocida', icon: '❔' };
  return { label: entry[0], icon: isNight ? entry[2] : entry[1] };
}
