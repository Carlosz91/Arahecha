// Leaflet helpers shared by the Reportes map and the form's mini map.
// Same Esri World Dark Gray basemap as the radar (CARTO basemaps now need an API key).
// Tiles are not available past ~zoom 15 in the Esri set: higher zooms upscale the zoom-15 tiles.
export function addBasemap(L, map, maxZoom = 16) {
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    maxZoom,
    maxNativeZoom: 15,
    attribution: 'Tiles © Esri — Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors',
  }).addTo(map);
  if (!map.getPane('labels')) {
    map.createPane('labels');
    map.getPane('labels').style.zIndex = '450';
    map.getPane('labels').style.pointerEvents = 'none';
  }
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
    pane: 'labels',
    maxZoom,
    maxNativeZoom: 15,
  }).addTo(map);
}
