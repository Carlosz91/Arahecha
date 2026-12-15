# Arahecha

**Arahecha** ("ver el clima", en guaraní) es una aplicación web instalable (PWA) pensada para Paraguay. Muestra qué clima viene, avisa de eventos peligrosos antes de que lleguen y permite que la gente reporte lo que ocurre en su zona.

> Las alertas se calculan automáticamente a partir de modelos de pronóstico. **No son avisos oficiales** de la Dirección de Meteorología e Hidrología (DMH). Para avisos oficiales: https://www.meteorologia.gov.py

## Funciones

- **Alertas (próximas 48 h):** tormenta eléctrica, granizo, viento fuerte y extremo, y lluvia intensa con riesgo de raudales. El granizo se infiere de la energía de la tormenta (CAPE), no se confirma.
- **Pronóstico semanal:** 7 días para 56 ciudades, con un nivel de riesgo de granizo por día (Bajo, Medio, Alto). Es un riesgo estimado, no una probabilidad.
- **Radar y satélite:** lluvia (RainViewer) y satélite GOES-East, infrarrojo y a color (NASA GIBS), con animación.
- **Reportes ciudadanos:**
  - Raudales como reportes puntuales en un mapa y una lista.
  - Cortes de luz por zonas de ~1 km, en rojo y verde, decididos por mayoría de votos y confirmados con un mínimo de 3 votos vigentes.
- **Notificaciones push:** un primer aviso entre 12 y 3 horas antes del evento y un segundo cuando está cerca.
- **Uso sin conexión:** guarda los últimos datos para consultarlos sin internet.

## Estado del proyecto

| Parte | Estado |
| --- | --- |
| Pronóstico, alertas, radar y satélite | Funcionan. Probados en Chrome (ancho de celular). |
| Reportes | Funcionan en **modo demostración** (solo en el dispositivo). La migración de Supabase está escrita y probada contra una base local de prueba, pero **no está desplegada**. |
| Notificaciones push | Código y funciones de Supabase escritos, **no desplegados ni probados con envíos reales**. |
| Safari/iPhone, Firefox, escritorio | Sin verificar. |

Los umbrales de las alertas (CAPE, ráfagas, lluvia) son valores razonables **sin calibrar** con datos locales.

## Ejecutar en local

Requiere Node.js 20 o superior. La app es estática y no necesita compilación, pero **necesita un servidor** (los módulos ES no funcionan abriendo `index.html` con doble clic).

```bash
python -m http.server 8765
# abrir http://localhost:8765
```

Tests:

```bash
npm test
```

## Estructura

```
index.html, styles.css, sw.js, manifest.webmanifest
src/        lógica y pantallas (alertas, ciudades, radar, reportes, push)
tests/      pruebas con el test runner de Node (node --test)
supabase/   migraciones SQL y funciones edge (no desplegadas)
vendor/     Leaflet y supabase-js, versiones fijas
scripts/    utilidades (sincronización de código compartido con las funciones edge)
```

## Conectar el servidor (reportes y push)

Los pasos están en [`supabase/README.md`](supabase/README.md): crear el proyecto en Supabase, ejecutar las migraciones, activar los inicios de sesión anónimos, generar las claves VAPID y completar `src/config.js`. Ese archivo solo debe contener claves públicas; **nunca** la `service_role` ni la clave privada VAPID.

## Fuentes de datos y atribuciones

- Pronóstico: [Open-Meteo](https://open-meteo.com) (gratuito para uso no comercial, con atribución).
- Radar de lluvia: [RainViewer](https://www.rainviewer.com) (uso personal, educativo y comunitario pequeño).
- Satélite: [NASA GIBS](https://earthdata.nasa.gov/gibs) / NOAA GOES-East.
- Mapa base: Esri World Dark Gray, © Esri, HERE, Garmin, FAO, NOAA, USGS, © colaboradores de OpenStreetMap.
- Mapas: [Leaflet](https://leafletjs.com).

Si el proyecto pasa a un uso comercial, hay que revisar las condiciones de cada proveedor.
