# Test fixtures

`Copernicus_DSM_COG_30_N21_00_W158_00_DEM-overview.tif` is the first 58,039 bytes of the real Copernicus GLO-90 file for the 1° square holding eastern Oʻahu, read from the `copernicus-dem-90m` bucket on 2026-12-15. Those bytes hold the file's header and its smallest overview (300 × 300 cells), so the tests can check the reader against a GDAL-written file. The full-resolution tiles are left out.

Copernicus DEM © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA. Accessed from https://registry.opendata.aws/copernicus-dem/.

`cog-writer.mjs` writes small synthetic files in the same layout for the other tests.

`wikidata-entity.json` and `wikidata-labels.json` are hand-written answers in the shape of Wikidata's `wbgetentities` API (default JSON format), for a made-up item `Q4242`. Their ids, labels and files are invented; they cover ranks, `somevalue` and `novalue` snaks, a month-precision date with day `00`, a media legend qualifier, a value with only `numeric-id`, and a non-ASCII file name.
