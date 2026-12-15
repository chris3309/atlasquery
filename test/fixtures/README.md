# Test fixtures

`Copernicus_DSM_COG_30_N21_00_W158_00_DEM-overview.tif` is the first 58,039 bytes of the real Copernicus GLO-90 file for the 1° square holding eastern Oʻahu, read from the `copernicus-dem-90m` bucket on 2026-12-15. Those bytes hold the file's header and its smallest overview (300 × 300 cells), so the tests can check the reader against a GDAL-written file. The full-resolution tiles are left out.

Copernicus DEM © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA. Accessed from https://registry.opendata.aws/copernicus-dem/.

`cog-writer.mjs` writes small synthetic files in the same layout for the other tests.
