# places

`nearestPlace(lat, lon)` names the nearest town to a point, with its state and country, or null when no town is within 50 km. Offline: a photo's place is never sent to anyone. For the asset pipeline, the map and search (photos-api design §2).

The data is every town of 5,000 people or more from [GeoNames](https://www.geonames.org), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); `NOTICE` gives the credit it asks for.

## Depended on by

- **photos-worker**
