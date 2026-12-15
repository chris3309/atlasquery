# Atlas Query

Atlas Query is an OpenStreetMap query workspace. Generate Overpass QL from a description, review it in the editor, run it against Overpass, and inspect the results on a map or in a table. The startup view contains a saved sample of 32 San Francisco cafés from OpenStreetMap.

## Run locally

Use Node.js 18 or later from this directory.

```sh
npm run dev
```

Open http://localhost:4173. The app uses the browser’s built-in language model on supported desktop Chrome devices. Other browsers can use the built-in query templates or run editable Overpass QL. To use OpenAI locally, set `OPENAI_API_KEY` in the project’s `.env` and restart `npm run dev`. `OPENAI_MODEL` and `PORT` default to `gpt-4.1-mini` and `4173`. Photo analysis uses `OPENAI_PHOTO_MODEL` when it is set, otherwise `OPENAI_MODEL`. It needs a model that accepts image input. Shell environment variables override `.env`. For a hosted Site, set the key as a private Sites runtime secret and keep the Site private when using its shared key.

## Query behavior

- The assistant returns a structured search plan. Atlas Query compiles it to Overpass QL for review. Select **Run query** to execute it, or edit the QL directly.
- `{{bbox}}` expands to the current map viewport. A named administrative search resolves an exact OpenStreetMap boundary using the supplied jurisdictions, for example `St. Charles County, Missouri`. For proximity searches, the anchor search includes a margin beyond the target bounds.
- Export downloads returned features that have map geometry as GeoJSON. Raw JSON includes returned result records, including records without geometry.
- **CSV** downloads every result record in table order, one row per OSM element, with its name, type, id, main tag, coordinates, OpenStreetMap link and all tags as JSON. Clue searches add a `clue_fit` column. Records without a location keep blank coordinates. Text that a spreadsheet could read as a formula is prefixed with an apostrophe.
- Query history is stored in the current browser.
- The link button above the query editor copies a link with the query and map view in its `#` fragment, which browsers do not send to the server. Opening the link loads the query for review and does not run it.
- Live queries use the selected Overpass server. Automatic mode uses the Dresel North America instance for supported searches with bounds in that region and the global Private.coffee instance elsewhere. OpenFreeMap supplies the default basemap.
- **Turbo** in the workspace footer opens the current query and map view on overpass-turbo.eu in a new tab, for its wizard, styling and sharing tools. The query is not run until you run it there.
- The map’s layers button switches between Dark, Light, and Satellite. Satellite uses the [EOxCloudless 2016 mosaic](https://cloudless.eox.at/license-non-commercial), which contains modified Copernicus Sentinel data from 2016 and 2017.
- The arrow button under the fit button moves the map to your current location, after the browser asks for permission. The location is shown on the map only and is not sent or saved.

## Where was this taken?

Choose **Where was this taken?** in the sidebar to search by landmarks from your own photos or published media. Add a photo by choosing, dropping, or pasting it, add optional notes such as the year or a likely country, then select **Analyze photo**. The OpenAI model estimates the region from the place shown, lists the evidence and up to three other possible locations, and suggests a candidate feature with nearby clues. The map moves to the estimated region and the clues compile into a query for that map view. Select another possible location to move the map there. The browser resizes the photo to 1,600 pixels on its longest side and re-encodes it as JPEG, which removes metadata such as GPS tags, before sending it. Photo analysis requires an OpenAI API key.

Without a photo, describe the candidate and surrounding features, then select **Interpret clues**. You can also enter the candidate and clues by hand or load the **Church example**. Feature fields accept presets or OpenStreetMap tags such as `waterway=river`.

Review up to six clues before running the search. **Near** requires a mapped feature within the radius and **Far** rules it out within that radius. Every clue applies to the same candidate. Distances run from 1 meter to 25 kilometers. Named area lookups and the Overpass search start when you select **Run query**. Clue history stores the search plan.

Results with Near clues are sorted by **Clue fit**, the average of each clue’s relative proximity to its closest mapped anchor. The score measures from the candidate’s point or bounding-box center to anchor points or line segments. Atlas Query reads clipped anchor geometry in marked blocks of the same Overpass response and leaves it out of the map, results table, and export. Ranking can be unavailable when anchor geometry is incomplete or exceeds 1,000 anchors per clue. Far clues affect which candidates qualify. Generated feature searches return up to 1,000 candidates. Coverage depends on OpenStreetMap tagging, and a fit score measures the clues supplied rather than the likelihood of a photo’s origin.

`npm test` runs the query compiler and Overpass response regression checks. `npm run build` creates the Cloudflare Worker bundle used by Sites.
