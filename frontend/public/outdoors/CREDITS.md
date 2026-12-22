# Outdoor pictures: credits and licences

Everything around the house in the viewer (grass, fences, trees, houses, streets) is built in 3D in this repo
(`frontend/src/viewer/outdoors/`). The pictures in this folder are its materials and its two skies. All of them are
made from **CC0** (public domain) photos: free to use, change and share, also commercially, with no attribution
required. We credit the authors anyway.

`frontend/scripts/make_outdoor_images.py` downloads the originals and makes these files from them: it cuts the skies
out of the 360° photos, takes the average color out of the materials (the viewer adds its own), and puts the twigs
in `leaves.jpg` together from single leaves.

| File | Used for | Original | Author | Source |
|---|---|---|---|---|
| `suburban-sky.jpg`, `suburban-horizon.jpg` | sky of the suburban street | Rural Asphalt Road | Alexander Scholten | https://polyhaven.com/a/rural_asphalt_road |
| `rural-sky.jpg`, `rural-horizon.jpg` | sky of the countryside | Horn-Koppe Spring | Grzegorz Wronkowski | https://polyhaven.com/a/horn-koppe_spring |
| `boards.jpg` | fences | Brown Planks 03 | Rob Tuytel | https://polyhaven.com/a/brown_planks_03 |
| `siding.jpg` | house walls | Brown Planks 05 | Rob Tuytel | https://polyhaven.com/a/brown_planks_05 |
| `metal.jpg` | barn | Box Profile Metal Sheet | Amal Kumar | https://polyhaven.com/a/box_profile_metal_sheet |
| `gravel.jpg` | country road | Gravel Floor 02 | Dimitrios Savva (photography), Jenelle van Heerden (processing) | https://polyhaven.com/a/gravel_floor_02 |
| `bark.jpg` | tree trunks, poles, hay bales | Bark Brown 02 | Rob Tuytel | https://polyhaven.com/a/bark_brown_02 |
| `turf.jpg` | ground under the grass | Grass005 | ambientCG | https://ambientcg.com/a/Grass005 |
| `shingles.jpg` | roofs | RoofingTiles003 | ambientCG | https://ambientcg.com/a/RoofingTiles003 |
| `asphalt.jpg` | street | Asphalt031 | ambientCG | https://ambientcg.com/a/Asphalt031 |
| `concrete.jpg` | sidewalks, drives, silo | Concrete034 | ambientCG | https://ambientcg.com/a/Concrete034 |
| `leaves.jpg` | leaves of trees and shrubs | LeafSet024, LeafSet019 | ambientCG | https://ambientcg.com/a/LeafSet024, https://ambientcg.com/a/LeafSet019 |

Licence: CC0 1.0 Universal ([Poly Haven](https://polyhaven.com/license), [ambientCG](https://docs.ambientcg.com/license/)).
