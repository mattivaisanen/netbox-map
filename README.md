# netbox-map

A NetBox plugin that puts your network on a map, for anyone who needs to see
where things are: which building a site is in, which room a rack stands in,
which way a cable runs. Open a map and you see your NetBox objects in place,
and click through to them.

![A floor plan with racks, switches and the cables between them](docs/images/map.png)

## What it does

- **Maps:** a real world map with your own images (floor plans, site
  drawings) on top, or just your own image. Maps can contain other maps: a
  campus leads to a building, the building to each floor.
- **Markers:** any NetBox object at a point, a link to another map, or a text
  label. The same object can be on several maps.
- **Shapes:** lines, areas, circles and junctions, for room outlines,
  coverage areas or manholes. An area can open another map.
- **Cable routes and wireless links:** lines tied to a NetBox cable, cable
  bundle, circuit or wireless link. Cables sharing a way are drawn side by
  side, and missing ones can be suggested.
- **Details on hover:** rest the mouse on an object to see its details.
- **Device health:** an optional colored dot showing how old a value on the
  device is, such as when it last answered.
- **Show on map:** a button on every object that is on a map, and the map
  itself on the region, site group, site, location or rack it belongs to.
- **Export:** save a map as PNG, SVG or PDF.

Maps are drawn and edited in NetBox by dragging and drawing. The plugin never
changes NetBox's own data, and doesn't find positions by itself: you place the
objects.

## Requirements

- NetBox 4.7 or later (tested on 4.7.0 and 4.7.7). On an older NetBox the
  plugin is skipped with a warning and NetBox starts without it.
- No other plugins or Python packages.
- For world maps, browsers must reach the background servers. By default
  these are OpenFreeMap (shown first), OpenStreetMap and Esri; the place
  search in the editor uses OpenStreetMap's Nominatim. Servers in your own
  network can be [set instead](docs/configuration.md). Image-only maps need
  none.

## Installation

Install into NetBox's Python environment:

```bash
pip install git+https://github.com/mattivaisanen/netbox-map.git@v0.2.0
```

Enable it in `configuration.py`:

```python
PLUGINS = ['netbox_map']
```

Create the plugin's tables and restart NetBox:

```bash
cd /opt/netbox/netbox && python manage.py migrate netbox_map
sudo systemctl restart netbox
```

Give users the `netbox_map` permissions they need under
**Admin → Permissions**. See [docs/installation.md](docs/installation.md).

## Upgrading

```bash
pip install --upgrade --force-reinstall --no-deps git+https://github.com/mattivaisanen/netbox-map.git@v0.2.0
cd /opt/netbox/netbox && python manage.py migrate
```

Then restart NetBox. The [changelog](CHANGELOG.md) lists what each version
needs.

## Uninstalling

The plugin keeps everything in its own tables and never changes NetBox's
own data. To remove it cleanly:

```bash
cd /opt/netbox/netbox
python manage.py prepare_map_uninstall
python manage.py migrate netbox_map zero
```

Then take `netbox_map` out of `PLUGINS`, restart NetBox and
`pip uninstall netbox-map`. See
[docs/installation.md](docs/installation.md#uninstalling) for what each step
does.

## Documentation

- [Installation, upgrading and uninstalling](docs/installation.md)
- [Using maps](docs/usage.md)
- [Configuration](docs/configuration.md)
- [Developer notes](DEVELOPER.md)
- [Changelog](CHANGELOG.md)

## License

Apache License 2.0, see [LICENSE](LICENSE). Includes
[Leaflet](https://leafletjs.com) 1.9.4 (BSD 2-Clause, see
`netbox_map/assets/LICENSE-leaflet.txt`) and
[MapLibre GL JS](https://maplibre.org) 5.24.2 (BSD 3-Clause, see
`netbox_map/assets/LICENSE-maplibre.txt`).
