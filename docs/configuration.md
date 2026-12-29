# Configuration

Settings live under `PLUGINS_CONFIG['netbox_map']` in NetBox's
`configuration.py`. All are optional. A setting of the wrong type falls back
to its default; `python manage.py check` lists such mistakes.

| Key | Type | Default | Description |
|---|---|---|---|
| `base_layers` | list | Simple, Regular, Satellite (see below) | Backgrounds of world maps. Users switch between them in the map's side panel. Empty list: world maps have no background. |
| `default_colors` | dict | `{}` | Colors for markers and shapes that have none of their own, by kind. See below. |
| `device_health` | dict | `{}` (off) | A small colored dot on device markers showing how fresh a value on the device is. See below. |
| `geocoder_url` | string | `'https://nominatim.openstreetmap.org/search'` | Address of a [Nominatim](https://nominatim.org)-compatible search, used by the place box in the map editor. The browser calls it directly. Empty: the box accepts only coordinates. |
| `hover_fields` | dict | `{}` | Details on the card shown when the mouse rests on a marker or a cable route, per object type. See below. |
| `role_icons` | dict | `{}` | Icons of device markers by device role slug, for roles the built-in word match does not recognize. See below. |
| `rack_elevation` | boolean | `True` | Show a rack's front elevation on its card. |
| `suggest_front_ports` | boolean | `False` | **Suggest Cables** also lists cables with an end on a front port (patch cords). Off: only cables between rear ports, interfaces and other ports are suggested. |

Image-only maps never load tiles.

## Background layers

Each entry of `base_layers` is one background:

| Key | Description |
|---|---|
| `name` | Shown on the layer's button. |
| `url` | For a tile server: the tile address, with `{z}`, `{x}` and `{y}` where the zoom level and tile numbers go. `{s}` (subdomain) and `{r}` (`@2x` on high-resolution screens) also work. |
| `attribution` | Credit shown in the map's corner. HTML is allowed. Most tile servers require one. |
| `max_zoom` | Highest zoom level the server offers (default 19). Maps zoom in further, to level 22, by enlarging the last tiles. Zooming goes in half steps. |
| `style` | For a vector map, instead of `url`: the address of a [MapLibre style](https://maplibre.org/maplibre-style-spec/). Vector maps stay sharp at every zoom. The browser loads MapLibre GL (bundled with the plugin) the first time one is shown. |
| `labels` | Vector maps only. `False` leaves out all names and icons. Default `True`. |
| `filter` | A CSS filter for the layer, such as `'grayscale(1) contrast(0.9)'` for a plain, colorless map. |

For tile servers, other keys go to Leaflet's
[tile layer options](https://leafletjs.com/reference.html#tilelayer-option),
such as `subdomains`.

The pictures of world maps on the maps page (grid view) use the first
background with a `url`; vector backgrounds are skipped there because they
are too heavy to draw once per card.

The defaults are:

| Name | Source | Terms |
|---|---|---|
| Simple | OpenFreeMap Positron (vector), without names, in gray | No key or registration. [OpenFreeMap](https://openfreemap.org): free, also for commercial use, with attribution. |
| Regular | OpenStreetMap | [Tile usage policy](https://operations.osmfoundation.org/policies/tiles/): free for light use. |
| Satellite | Esri World Imagery | [Esri terms of use](https://www.esri.com/en-us/legal/terms/full-master-agreement). |

Check that the terms fit how your organization uses NetBox. To use other
sources, or only some of these, list them yourself:

```python
PLUGINS_CONFIG = {
    'netbox_map': {
        'base_layers': [
            {
                'name': 'Streets',
                'url': 'https://tiles.example.net/streets/{z}/{x}/{y}.png',
                'attribution': 'Map data from our own tile server',
                'max_zoom': 18,
            },
            {
                'name': 'Aerial',
                'url': 'https://tiles.example.net/aerial/{z}/{x}/{y}.jpg',
                'attribution': 'Aerial images from our own tile server',
            },
        ],
    },
}
```

When the browsers using NetBox can't reach the internet, list only tile
servers inside the network, and set `geocoder_url` to an internal search
or to `''`.

OpenStreetMap requires a referrer on tile requests, so tiles are requested
with NetBox's address (without the page path), although NetBox otherwise
sends none to other sites. The place search follows OpenStreetMap's
[Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/):
it searches once when the user presses Enter, never while typing, and
lists up to five places to pick from.

## Cards

`hover_fields` maps an object type (`app_label.model`) to the fields its
card shows, in order. A field can be a field of the object, a path through
related objects with dots, or `cf.` and a custom field's name. Names the
object doesn't have are left out. Types not listed keep the built-in
choice:

| Type | Fields |
|---|---|
| Device | status, role, device type, primary IP, rack, position |
| Rack | status, role, location, height; plus the elevation and the devices in it |
| Cable | status, type, length; both ends are always the title, the label under it |
| Circuit | status, provider, type |
| Wireless link | status, SSID, distance; both ends are always the title, the SSID under it |
| Anything else | status, description |

```python
PLUGINS_CONFIG = {
    'netbox_map': {
        'hover_fields': {
            'dcim.device': ['status', 'device_type.manufacturer', 'device_type', 'primary_ip4', 'serial', 'cf.owner'],
            'dcim.cable': ['status', 'label', 'length', 'tenant'],
        },
    },
}
```

## Default colors

`default_colors` sets colors by kind, as hex such as `'4caf50'`:

| Type | Used for |
|---|---|
| `device`, `rack`, `object` | Markers of devices, racks and other objects without a color of their own, instead of their status color. A device whose role has a color uses the role's color instead. |
| `cable` | Cable routes without a color of their own whose cable has no color, instead of their status color. |
| `wireless` | Wireless links without a color of their own, instead of their status color. |
| `line`, `area`, `circle`, `junction` | Shapes still in the color new shapes get (`#2196f3`). |

Changing a setting recolors everything that has no color of its own.

```python
PLUGINS_CONFIG = {
    'netbox_map': {
        'default_colors': {'rack': '455a64', 'junction': '795548', 'area': '9e9e9e'},
    },
}
```


## Device role icons

Device markers show an icon for their device role. The icon is found from
the words in the role's slug and name, in this order. The first match wins:

| Words in the role | Icon |
|---|---|
| firewall, fw, ngfw, utm | `wall-fire` |
| camera, cam, cctv, nvr, surveillance | `cctv` |
| printer, print, mfp, plotter | `printer` |
| load balancer, lb, adc | `scale-balance` |
| router, gateway, gw | `router` |
| access point, ap, wap, wifi, wlan, wireless | `access-point` |
| switch, sw | `router-network` |
| storage, nas, san | `nas` |
| ups, battery | `battery-charging-high` |
| pdu, power | `power-socket-eu` |
| phone, voip, telephone | `phone-voip` |
| console, terminal server, kvm | `console` |
| patch panel, patch | `ethernet` |
| modem, ont, cpe | `router-wireless` |
| laptop, notebook | `laptop` |
| workstation, desktop, pc, computer | `desktop-tower` |
| display, screen, signage | `monitor` |
| door, access control, badge, card reader | `door-closed-lock` |
| sensor, environment, temperature | `thermometer` |
| server, host, hypervisor, compute, esxi, blade | `server` |

Words of four or more letters also match longer words, so "cameras" and
"switches" match too. A role that matches nothing keeps the server icon.
A marker with an icon of its own keeps it.

`role_icons` sets the icon of a role by its slug, for roles that are not
recognized or get the wrong icon. Use any
[Material Design Icons](https://pictogrammers.com/library/mdi/) name,
without the `mdi-` prefix:

```python
PLUGINS_CONFIG = {
    'netbox_map': {
        'role_icons': {'kiosk': 'monitor', 'lab-gear': 'flask-outline'},
    },
}
```

Users who may not view device roles see the server icon on every device.

## Device health

`device_health` puts a small colored dot on the corner of every device
marker. The dot shows how old a value on the device is, for example the
last time a monitoring job reached it. The plugin only reads the value;
anything can fill it: a custom field set by a script, another plugin, or
a person. Resting the mouse on the dot shows the field and the age.

| Key | Type | Default | Description |
|---|---|---|---|
| `field` | string | `''` | Where the value is: `cf.` and a custom field's name, or a path through the device's attributes with dots. Empty: no dots. |
| `label` | string | the field's name | Shown before the age in the dot's tooltip. |
| `unit` | string | `'minutes'` | Unit of numeric values: `seconds`, `minutes`, `hours` or `days`. |
| `levels` | list | `[[5, 'green'], [15, 'orange']]` | `[age, color]` pairs, in `unit`. The first level the age is at or below gives the color. |
| `over` | string | `'red'` | Color when the age is above every level. |
| `missing` | string | `'gray'` | Color when the device has no value, or one that can't be read. `''`: no dot. |

A color is `green`, `orange`, `red` or `gray`, which follow NetBox's theme,
or a fixed hex color such as `'2e7d32'`.

The value can be:

- **A number:** the age itself, in `unit` (such as minutes since the
  device last answered). Numbers stored as text work too.
- **A date or a date and time** (a custom field of that type, or ISO 8601
  text): its age from now. Times without a time zone are in NetBox's
  `TIME_ZONE`.

Colors are hex, such as `'4caf50'`. The dots show the values as they were
when the map was opened; reload the page to update them. Custom fields
cost nothing extra to read; a path through related objects may cost one
query per device.

```python
PLUGINS_CONFIG = {
    'netbox_map': {
        'device_health': {
            'field': 'cf.backup_age',
            'label': 'Last backup',
            'unit': 'hours',
            'levels': [[24, '2e7d32'], [72, 'f9a825']],
            'over': 'c62828',
        },
    },
}
```
