// Supported cities (approximate city-centre coordinates), with their department.
// Coordinates were checked against the Open-Meteo geocoding API (country=PY); a few small
// towns the geocoder does not know (San Pedro de Ycuamandyyú, San Ignacio, Santa Rita,
// Mariscal Estigarribia) use hand-entered coordinates. The forecast request rounds to 2 decimals anyway.
// The server-side copy in supabase/functions/_shared/cities.js is generated: node scripts/sync-shared.mjs
export const CITIES = Object.freeze([
  { id: 'asuncion', name: 'Asunción', department: 'Capital', lat: -25.2637, lon: -57.5759 },
  { id: 'aregua', name: 'Areguá', department: 'Central', lat: -25.3124, lon: -57.385 },
  { id: 'ayolas', name: 'Ayolas', department: 'Misiones', lat: -27.3723, lon: -56.8538 },
  { id: 'bahia-negra', name: 'Bahía Negra', department: 'Alto Paraguay', lat: -20.2297, lon: -58.1686 },
  { id: 'benjamin-aceval', name: 'Benjamín Aceval', department: 'Presidente Hayes', lat: -24.9974, lon: -57.5524 },
  { id: 'caacupe', name: 'Caacupé', department: 'Cordillera', lat: -25.3868, lon: -57.1408 },
  { id: 'caaguazu', name: 'Caaguazú', department: 'Caaguazú', lat: -25.471, lon: -56.016 },
  { id: 'caazapa', name: 'Caazapá', department: 'Caazapá', lat: -26.1966, lon: -56.3679 },
  { id: 'capiata', name: 'Capiatá', department: 'Central', lat: -25.3552, lon: -57.4455 },
  { id: 'capitan-bado', name: 'Capitán Bado', department: 'Amambay', lat: -23.2673, lon: -55.5388 },
  { id: 'caraguatay', name: 'Caraguatay', department: 'Cordillera', lat: -25.2384, lon: -56.8269 },
  { id: 'carapegua', name: 'Carapeguá', department: 'Paraguarí', lat: -25.7634, lon: -57.2468 },
  { id: 'ciudad-del-este', name: 'Ciudad del Este', department: 'Alto Paraná', lat: -25.5097, lon: -54.6111 },
  { id: 'concepcion', name: 'Concepción', department: 'Concepción', lat: -23.4064, lon: -57.4344 },
  { id: 'coronel-oviedo', name: 'Coronel Oviedo', department: 'Caaguazú', lat: -25.45, lon: -56.45 },
  { id: 'curuguaty', name: 'Curuguaty', department: 'Canindeyú', lat: -24.4718, lon: -55.6923 },
  { id: 'encarnacion', name: 'Encarnación', department: 'Itapúa', lat: -27.3306, lon: -55.8667 },
  { id: 'eusebio-ayala', name: 'Eusebio Ayala', department: 'Cordillera', lat: -25.3828, lon: -56.9609 },
  { id: 'fernando-de-la-mora', name: 'Fernando de la Mora', department: 'Central', lat: -25.3386, lon: -57.5217 },
  { id: 'filadelfia', name: 'Filadelfia', department: 'Boquerón', lat: -22.35, lon: -60.0333 },
  { id: 'fuerte-olimpo', name: 'Fuerte Olimpo', department: 'Alto Paraguay', lat: -21.0415, lon: -57.8738 },
  { id: 'guarambare', name: 'Guarambaré', department: 'Central', lat: -25.491, lon: -57.4557 },
  { id: 'hernandarias', name: 'Hernandarias', department: 'Alto Paraná', lat: -25.4017, lon: -54.6412 },
  { id: 'hohenau', name: 'Hohenau', department: 'Itapúa', lat: -27.0667, lon: -55.6333 },
  { id: 'horqueta', name: 'Horqueta', department: 'Concepción', lat: -23.3432, lon: -57.0521 },
  { id: 'humaita', name: 'Humaitá', department: 'Ñeembucú', lat: -27.0689, lon: -58.5072 },
  { id: 'itaugua', name: 'Itauguá', department: 'Central', lat: -25.3926, lon: -57.3542 },
  { id: 'katuete', name: 'Katueté', department: 'Canindeyú', lat: -24.2472, lon: -54.7634 },
  { id: 'lambare', name: 'Lambaré', department: 'Central', lat: -25.3468, lon: -57.6065 },
  { id: 'limpio', name: 'Limpio', department: 'Central', lat: -25.1661, lon: -57.4856 },
  { id: 'loma-plata', name: 'Loma Plata', department: 'Boquerón', lat: -22.3829, lon: -59.8355 },
  { id: 'luque', name: 'Luque', department: 'Central', lat: -25.2667, lon: -57.4872 },
  { id: 'mariano-roque-alonso', name: 'Mariano Roque Alonso', department: 'Central', lat: -25.2079, lon: -57.532 },
  { id: 'mariscal-estigarribia', name: 'Mariscal Estigarribia', department: 'Boquerón', lat: -22.0333, lon: -60.6167 },
  { id: 'minga-guazu', name: 'Minga Guazú', department: 'Alto Paraná', lat: -25.4847, lon: -54.7669 },
  { id: 'nemby', name: 'Ñemby', department: 'Central', lat: -25.3949, lon: -57.5357 },
  { id: 'paraguari', name: 'Paraguarí', department: 'Paraguarí', lat: -25.6208, lon: -57.1472 },
  { id: 'pedro-juan-caballero', name: 'Pedro Juan Caballero', department: 'Amambay', lat: -22.5469, lon: -55.7289 },
  { id: 'pilar', name: 'Pilar', department: 'Ñeembucú', lat: -26.8667, lon: -58.3 },
  { id: 'presidente-franco', name: 'Presidente Franco', department: 'Alto Paraná', lat: -25.5638, lon: -54.611 },
  { id: 'salto-del-guaira', name: 'Salto del Guairá', department: 'Canindeyú', lat: -24.0667, lon: -54.3167 },
  { id: 'san-estanislao', name: 'San Estanislao', department: 'San Pedro', lat: -24.6657, lon: -56.4467 },
  { id: 'san-ignacio', name: 'San Ignacio', department: 'Misiones', lat: -26.89, lon: -57.04 },
  { id: 'san-juan-bautista', name: 'San Juan Bautista', department: 'Misiones', lat: -26.6703, lon: -57.1407 },
  { id: 'san-lorenzo', name: 'San Lorenzo', department: 'Central', lat: -25.3397, lon: -57.5086 },
  { id: 'san-pedro-de-ycuamandyyu', name: 'San Pedro de Ycuamandyyú', department: 'San Pedro', lat: -24.0928, lon: -57.0836 },
  { id: 'santa-rita', name: 'Santa Rita', department: 'Alto Paraná', lat: -25.82, lon: -55.05 },
  { id: 'villa-elisa', name: 'Villa Elisa', department: 'Central', lat: -25.3676, lon: -57.5927 },
  { id: 'villa-florida', name: 'Villa Florida', department: 'Misiones', lat: -26.4107, lon: -57.121 },
  { id: 'villa-hayes', name: 'Villa Hayes', department: 'Presidente Hayes', lat: -25.093, lon: -57.5273 },
  { id: 'villarrica', name: 'Villarrica', department: 'Guairá', lat: -25.75, lon: -56.4333 },
  { id: 'villeta', name: 'Villeta', department: 'Central', lat: -25.5069, lon: -57.5663 },
  { id: 'yaguaron', name: 'Yaguarón', department: 'Paraguarí', lat: -25.5622, lon: -57.2866 },
  { id: 'yby-yau', name: 'Yby Yaú', department: 'Concepción', lat: -22.9661, lon: -56.5407 },
  { id: 'ypacarai', name: 'Ypacaraí', department: 'Central', lat: -25.4078, lon: -57.2889 },
  { id: 'ypane', name: 'Ypané', department: 'Central', lat: -25.4561, lon: -57.5069 },
]);

export const DEFAULT_CITY_ID = 'asuncion';
export const GEO_ID = 'geo';

export const getCityById = (id) => CITIES.find((c) => c.id === id);

const byName = (a, b) => a.localeCompare(b, 'es');

/**
 * Group cities by department for the selector: departments and the cities inside each
 * are sorted alphabetically (Spanish collation). Does not mutate the input.
 * @returns {{department:string, cities:object[]}[]}
 */
export function groupCitiesByDepartment(cities) {
  const map = new Map();
  for (const c of cities) {
    if (!map.has(c.department)) map.set(c.department, []);
    map.get(c.department).push(c);
  }
  return [...map.entries()]
    .sort(([a], [b]) => byName(a, b))
    .map(([department, list]) => ({ department, cities: [...list].sort((a, b) => byName(a.name, b.name)) }));
}
