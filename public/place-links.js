// Links that open a result's location in other map and street-level imagery services.
// Coordinates are rounded to 6 decimals (about 10 cm), which is finer than any of these services use.

const fixed = value => Number(value.toFixed(6)).toString();

function validPoint(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

export function coordinateText(lat, lon) {
  return validPoint(lat, lon) ? `${fixed(lat)}, ${fixed(lon)}` : '';
}

export function placeLinks(lat, lon) {
  if (!validPoint(lat, lon)) return [];
  const point = `${fixed(lat)},${fixed(lon)}`;
  const maps = new URL('https://www.google.com/maps/search/');
  maps.searchParams.set('api', '1');
  maps.searchParams.set('query', point);
  // Opens the closest Google Street View panorama, or the map when there is none.
  const streetView = new URL('https://www.google.com/maps/@');
  streetView.searchParams.set('api', '1');
  streetView.searchParams.set('map_action', 'pano');
  streetView.searchParams.set('viewpoint', point);
  const mapillary = new URL('https://www.mapillary.com/app/');
  mapillary.searchParams.set('lat', fixed(lat));
  mapillary.searchParams.set('lng', fixed(lon));
  mapillary.searchParams.set('z', '17');
  return [
    { label: 'Google Maps', title: 'Open this location in Google Maps', href: maps.href },
    { label: 'Street View', title: 'Open the nearest Google Street View panorama', href: streetView.href },
    { label: 'Mapillary', title: 'Browse crowd-sourced street-level photos near this location on Mapillary', href: mapillary.href }
  ];
}

// Other map services with their own satellite or aerial imagery, which often differs in date and quality
// from Esri's and Google's, so a second look can show what one image hides. Built from each service's own
// link format: Bing Maps aerial (cp=lat~lon), Apple Maps satellite with labels (t=h), Yandex Maps
// satellite (longitude first, with a placemark), and Google Earth on the web looking straight down (0 tilt, 35° field of view, from 800 m).
export function moreMapLinks(lat, lon) {
  if (!validPoint(lat, lon)) return [];
  const la = fixed(lat);
  const lo = fixed(lon);
  return [
    { label: 'Bing', title: 'Open Bing Maps aerial imagery here', href: `https://www.bing.com/maps?cp=${la}~${lo}&lvl=18&style=a` },
    { label: 'Apple', title: 'Open Apple Maps satellite imagery here', href: `https://maps.apple.com/?ll=${la},${lo}&q=${la},${lo}&z=18&t=h` },
    { label: 'Yandex', title: 'Open Yandex Maps satellite imagery here', href: `https://yandex.com/maps/?ll=${lo},${la}&z=18&l=sat&pt=${lo},${la}` },
    { label: 'Google Earth', title: 'Open Google Earth on the web here', href: `https://earth.google.com/web/@${la},${lo},0a,800d,35y,0h,0t,0r` }
  ];
}
