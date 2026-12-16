# Atlas Query

Atlas Query is an OpenStreetMap query workspace. Generate Overpass QL from a description, review it in the editor, run it against Overpass, and inspect the results on a map or in a table. The map opens on St. Louis, Missouri with the cafés example ready to run. A shared link opens on its own map view instead.

## Run locally

Use Node.js 18 or later from this directory.

```sh
npm run dev
```

Open http://localhost:4173. The app uses the browser’s built-in language model on supported desktop Chrome devices. Other browsers can use the built-in query templates or run editable Overpass QL. To use OpenAI locally, set `OPENAI_API_KEY` in the project’s `.env` and restart `npm run dev`. `OPENAI_MODEL` and `PORT` default to `gpt-4.1-mini` and `4173`. Photo analysis uses `OPENAI_PHOTO_MODEL` when it is set, otherwise `OPENAI_MODEL`. It needs a model that accepts image input. Shell environment variables override `.env`. For a hosted Site, set the key as a private Sites runtime secret and keep the Site private when using its shared key. The OpenAI endpoints answer only requests sent by the workspace's own pages, and each visitor can make 20 generations and 6 photo analyses a minute. These checks slow down misuse but don't replace keeping the Site private and setting a spending limit on the key. The local dev server answers only at `localhost`, `127.0.0.1` or `[::1]`.

## Query behavior

- The assistant returns a structured search plan. Atlas Query compiles it to Overpass QL for review. Select **Run query** to execute it, or edit the QL directly.
- `{{bbox}}` expands to the current map viewport. A named administrative search resolves an exact OpenStreetMap boundary using the supplied jurisdictions, for example `St. Charles County, Missouri`. For proximity searches, the anchor search includes a margin beyond the target bounds.
- Export downloads returned features that have map geometry as GeoJSON. Raw JSON includes returned result records, including records without geometry.
- **CSV** downloads every result record in table order, one row per OSM element, with its name, type, id, main tag, coordinates, OpenStreetMap link and all tags as JSON. Clue searches add a `clue_fit` column. Records without a location keep blank coordinates. Text that a spreadsheet could read as a formula is prefixed with an apostrophe.
- Query history is stored in the current browser.
- While a query runs, a bar moves along the top of the map and the results table dims under a **Searching…** label, so a slow answer is visible wherever you are looking. When the table has nothing to show, it says why and offers the next step: **Clear filter** when the filter hides every result, or **Zoom out** when a search of the map area found nothing.
- The filter above the results table matches every word you type against each result’s name, main tag, element, and all of its tag keys and values, so `coffee` or a street name finds results whose names don't mention it. Use `key=text` to match part of one tag’s value, such as `cuisine=coffee` or `addr:street=main`, `key=*` for any value, such as `wheelchair=*`, and quotes for a phrase, such as `"blue bottle"` or `addr:street="main street"`.
- The link button above the query editor copies a link with the query and map view in its `#` fragment, which browsers do not send to the server. Opening the link loads the query for review and does not run it.
- Live queries use the selected Overpass server. Automatic mode uses the Dresel North America instance for supported searches with bounds in that region and the global Private.coffee instance elsewhere. When a server is down (for example its database is unavailable), rate limits the request, can't be reached or takes too long, Automatic tries the next one, ending with overpass-api.de, the server overpass-turbo.eu uses. If every server fails and some were only busy or unreachable, Atlas Query waits 5 seconds and asks those once more, then lists each server it tried and why it failed. A server picked by hand is used alone. Query errors are not retried. OpenFreeMap supplies the default basemap.
- **Turbo** in the workspace footer opens the current query and map view on overpass-turbo.eu in a new tab, for its wizard, styling and sharing tools. The query is not run until you run it there.
- The map’s layers button switches between Dark, Light, Satellite, and Wayback. Satellite uses the [EOxCloudless 2016 mosaic](https://cloudless.eox.at/license-non-commercial), which contains modified Copernicus Sentinel data from 2016 and 2017.
- **Wayback** shows a dated release of Esri’s World Imagery from [World Imagery Wayback](https://livingatlas.arcgis.com/wayback/), which has kept every release since February 2014. Pick a release in **Imagery release** on the map, or leave it on **Follow time machine** to show the newest release on or before the time machine date, or the newest release when the time machine is off. A release date is when Esri published the basemap, and its imagery was taken earlier. Wayback imagery is provided by Esri under Esri’s terms of use, not an open license, and the map keeps Esri’s attribution.
- **Imagery history** in a result’s popup lists each distinct Esri image of that spot since 2014, oldest first, with the date it was taken, the provider and its resolution where Esri’s metadata has them. Select a date to show that release on the map. Atlas Query checks the imagery tile under the result at the current zoom, from 14 to 18, so zooming in narrows the check to a smaller area. It treats consecutive releases whose tiles have the same size as one image.
- The arrow button under the fit button moves the map to your current location, after the browser asks for permission. The location is shown on the map only and is not sent or saved.
- A result’s popup links its location to Google Maps, the nearest Google Street View panorama, and Mapillary’s crowd-sourced street-level photos, each in a new tab, and **Copy coordinates** copies its latitude and longitude. Lines and areas use the middle of their bounding box.

## Where was this taken?

Choose **Where was this taken?** in the sidebar to search by landmarks from your own photos or published media. Add a photo by choosing, dropping, or pasting it, add optional notes such as the year or a likely country, then select **Analyze photo**. The OpenAI model estimates the region from the place shown, lists the evidence and up to three other possible locations, and suggests a candidate feature with nearby clues. The map moves to the estimated region and the clues compile into a query for that map view. Select another possible location to move the map there. The browser resizes the photo to 1,600 pixels on its longest side and re-encodes it as JPEG, which removes metadata such as GPS tags, before sending it. Photo analysis requires an OpenAI API key.

Before resizing, Atlas Query reads the photo's own metadata in the browser with [exifr](https://github.com/MikeKovarik/exifr) (MIT), and nothing extra is sent anywhere. **From the photo's own metadata** shows what it found:

- **GPS:** the map moves to the position and pins it, with a circle for the GPS accuracy when the camera recorded one. Analyze photo may then be unnecessary. **Show on map** returns to the pin.
- **Taken:** the capture date and time as the camera's clock showed them, with its UTC offset when recorded. The time machine switches to **As of a past date** on that day (or keeps **Changes since a date** with that day), so a search shows the map as it was then, and Wayback imagery set to **Follow time machine** follows it. Removing the photo restores the earlier time machine setting unless you changed it in the meantime. Photos taken before September 13, 2012 leave the time machine unchanged. **Imagery from then** shows the newest Wayback release on or before the capture day.

Metadata is read from JPEG and HEIC files. Photos saved from social media and messaging apps usually have it removed, and a camera's clock or GPS can be wrong, so treat it as a lead. A HEIC photo that the browser can't display still gives its metadata, but it can't be analyzed until it is saved as JPEG.

Without a photo, describe the candidate and surrounding features, then select **Interpret clues**. You can also enter the candidate and clues by hand or load the **Church example**. Feature fields accept presets or OpenStreetMap tags such as `waterway=river`.

Review up to six clues before running the search. **Near** requires a mapped feature within the radius and **Far** rules it out within that radius. Every clue applies to the same candidate. Distances run from 1 meter to 25 kilometers. Named area lookups and the Overpass search start when you select **Run query**. Clue history stores the search plan.

Results with Near clues are sorted by **Clue fit**, the average of each clue’s relative proximity to its closest mapped anchor. The score measures from the candidate’s point or bounding-box center to anchor points or line segments. Atlas Query reads clipped anchor geometry in marked blocks of the same Overpass response and leaves it out of the map, results table, and export. Ranking can be unavailable when anchor geometry is incomplete or exceeds 1,000 anchors per clue. Far clues affect which candidates qualify. Generated feature searches return up to 1,000 candidates. Coverage depends on OpenStreetMap tagging, and a fit score measures the clues supplied rather than the likelihood of a photo’s origin.

## Whole world search

Clue searches normally run on Overpass inside the current map view. Set **Search** in the clue panel to **Whole world** to run the same candidate and clues across all of OpenStreetMap instead, which helps when a photo gives no hint of the country. Whole world searches run on [QLever](https://qlever.dev/osm-planet), a SPARQL engine from the University of Freiburg whose public osm-planet index holds a full copy of OpenStreetMap converted by osm2rdf.

- The browser sends the clue plan, not a query, to the app's own server at `/api/world`. The server checks the plan, compiles it to SPARQL, and sends it to QLever, so the endpoint runs only clue searches. It answers requests from the workspace's own pages, up to 10 searches a minute per visitor. The query editor shows the SPARQL for review, and the share link and Turbo buttons are off while it holds SPARQL.
- Tag filters keep their Overpass meaning: `key!=value` also matches features without the key, and a bare key or `!key` checks that the tag exists or is missing. Each Near clue is a QLever spatial join (`libspatialjoin`, `within-dist`) between the candidate's geometry and each anchor's geometry, so a river or railway counts along its whole length. Far clues remove candidates within their radius.
- Results are ordered by **Clue fit**, the same average of relative proximity used for map-view searches, measured from the candidate's geometry to its closest anchor for each Near clue. Up to 1,000 results come back (or the query's own limit), best fit first, and the status line says when more matched. A second query fetches the tags of the returned features. Results are drawn as pins at each feature's centroid, and the map moves to show them.
- QLever's public server is a research service with no uptime promise and no published limits, so it can be slow or down. Whole world search then reports the problem and map-view search keeps working on Overpass. The server allows QLever 50 seconds for each of its two queries.
- QLever's copy of OpenStreetMap follows the weekly planet file, so it can be up to two weeks behind, and it has no history, so the time machine is off for Whole world search.

## Line of sight

Select the eye button on the map to check what can be seen from a spot. Click the map to place the observer. Atlas Query shades the ground in view within the chosen radius (1 to 20 km), reports the share of ground in view, and adds an **In view** column to the results table and a line to each result's popup. Click again, or click a result, to place a target. The panel then shows the terrain profile between the two points and whether the sight line clears it. When terrain blocks the view, it reports where, and how tall something at the target would need to be to show above it. Drag either marker to move it, or use **Observer at center** and **Target at center** to place them at the map center.

Set **Eye height** for the observer, such as 1.7 m for a person standing or more for a window or tower, and **Target height** for what you are looking for, such as a mast, a steeple, or a ship. The model includes Earth curvature with standard atmospheric refraction (k = 0.13) and treats the sea surface as level.

Elevation comes from the free, keyless [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Terrarium encoding), which combine sources such as SRTM, USGS 3DEP, and ETOPO. Tile resolution ranges from about 5 to 60 meters depending on the radius, and the underlying data is coarser in many areas. In **Ground** mode the terrain is bare earth, so buildings, trees, and other structures are not modeled, and an observer placed a few pixels off a summit or ridge can see much less than one on top of it. Profiles reach up to 100 km. Line of sight works between 84° north and south.

Switch **Heights** to **Surface** to use the [Copernicus DEM](https://registry.opendata.aws/copernicus-dem/), a surface model whose heights include buildings, infrastructure, and vegetation. Atlas Query reads the 30 m version (GLO-30) and falls back to the 90 m version (GLO-90) where 30 m is not public; squares with no file are open sea and read as sea level. The files are Cloud Optimized GeoTIFFs, one per 1° square, and `public/cog.js` reads only the header and the internal tiles a view needs, choosing a coarser overview for wide views. The Copernicus bucket does not allow browser reads (it sends no CORS headers), so the app fetches byte ranges through its own server at `/api/dem/<file>.tif`, which accepts only Copernicus DEM file names and ranges up to 8 MB. A view downloads a few megabytes. Keep in mind:

- 30 m cells blur single buildings into their surroundings, so Surface mode suits skylines, tree lines, and dense blocks more than one house.
- Eye and target heights start from the surface, so an observer placed on a building or in a forest stands on its roof or canopy.
- Copernicus heights come from TanDEM-X radar collected in the early 2010s, so newer buildings and cleared or grown woodland are not reflected.

Surface data: Copernicus DEM © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA.

## Time machine

Set **Time machine** under the query editor to search OpenStreetMap as it was on a past date. Choose **As of a past date** to run the query against the map on that day, or **Changes since a date** to run it for that day and for today and compare the two. Any query works, including generated queries and clue searches, and the date applies from midnight UTC.

When comparing, each result is marked in a **Change** column and on the map:

- **Added** (green): matches today but did not match on that date, because it was mapped since or its tags changed to match.
- **Gone** (red, dashed): matched on that date but not today. It is drawn as it was then, since it may no longer exist.
- **Changed** (amber): matches both times, with different tags or shape. It is drawn as it is now.
- **Same** (gray): matches both times unchanged.

Added and Gone results come first in the table, and the GeoJSON export adds a `change` property to each feature. For a count query, the comparison reports the two totals.

History searches use OpenStreetMap's history on the [Overpass API](https://overpass-api.de/) main instance, which goes back to September 13, 2012, when OpenStreetMap moved to its current license. With the Automatic server setting, time machine searches go to overpass-api.de, and **Full history · overpass-api.de** is also in the server list. Other servers may not keep history. A comparison runs two searches, so it takes about twice as long. A named administrative area is found by its boundary today, and the dated search uses that same boundary as it was on the date, so a boundary that did not exist yet returns no results. Shared links and query history keep the query but not the time machine date.

`npm test` runs the query compiler, Overpass response, QLever world search, and terrain model regression checks. `npm run build` creates the Cloudflare Worker bundle used by Sites.
