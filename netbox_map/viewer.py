"""
What the browser needs to draw a map: the map's settings, its overlays,
markers and shapes, the user's rights, and the REST API addresses the
editor saves to. Built here, handed to the page as JSON and drawn by
assets/map.js.

Positions go to the browser as stored (x, y). map.js turns them into
Leaflet's [y, x] order.
"""
from django.db.models import prefetch_related_objects
from django.middleware.csrf import get_token
from django.urls import reverse
from django.utils.http import urlencode
from django.utils.translation import gettext as _

from dcim.models import Cable, Device, Location
from wireless.models import WirelessLink

from . import cable_search, health, locations, role_icons, wireless_search
from .choices import BaseLayerChoices
from .models import MapMarker
from .settings import get_setting, hex_color, is_layer
from .visibility import sees, visible_objects

# Icons used when a marker has none of its own. Devices get their role's
# icon instead (role_icons.py).
DEFAULT_ICONS = {
    'dcim.rack': 'server-network',
    'dcim.site': 'domain',
    'dcim.location': 'floor-plan',
    'dcim.region': 'earth',
    'dcim.powerpanel': 'flash',
    'circuits.circuit': 'transit-connection-variant',
    'netbox_map.map': 'map-marker-path',
}
LABEL_ICON = 'label-outline'
OBJECT_ICON = 'map-marker'


# The kinds `default_colors` can name (see __init__.py).
COLOR_KINDS = ('device', 'rack', 'object', 'cable', 'wireless', 'line', 'area', 'circle', 'junction')


def default_colors():
    """The `default_colors` setting as {kind: '#rrggbb'}, skipping anything that isn't a color."""
    colors = {kind: hex_color(value) for kind, value in (get_setting('default_colors') or {}).items()}
    return {kind: color for kind, color in colors.items() if color and kind in COLOR_KINDS}


def tile_settings():
    return {
        # Each with at least a name and a tile `url` or a vector `style`; see __init__.py.
        'layers': [
            {'max_zoom': 19, 'attribution': '', **layer}
            for layer in get_setting('base_layers') or [] if is_layer(layer)
        ],
        'geocoder_url': get_setting('geocoder_url'),
    }


def describe(part, obj=None):
    """
    The description of a marker or shape: its own, else that of its object
    (a marker's device, a line's cable, ...), else ''.
    """
    return part.description or (getattr(obj, 'description', '') or '' if obj is not None else '')


def _marker(marker, user, visible=None, health_config=None, chosen_icons=None):
    """
    One marker for the browser, or None when the user may not see its object.
    `health_config` is health.settings() read once per map ({} when off); None: read it here.
    `chosen_icons` is role_icons.chosen_icons(), also read once per map; None: read it here.
    """
    obj = marker.object
    if marker.object_type_id and not sees(obj, user, visible):
        return None
    type_label = f'{marker.object_type.app_label}.{marker.object_type.model}' if marker.object_type_id else ''
    role = _role(obj, user, visible, chosen_icons)
    status_color = obj.get_status_color() if obj is not None and hasattr(obj, 'get_status_color') else None
    return {
        'id': marker.pk,
        # 'app.model:id', so the editor can tell which objects are already on the map.
        'object': f'{type_label}:{marker.object_id}' if marker.object_type_id else None,
        'x': marker.x,
        'y': marker.y,
        'label': str(marker),
        # Shown when the mouse rests on the marker.
        'description': describe(marker, obj),
        'label_offset': marker.label_offset,
        'type': str(marker.object_type.name).title() if marker.object_type_id else '',
        'url': obj.get_absolute_url() if obj is not None and hasattr(obj, 'get_absolute_url') else None,
        'map_link': marker.is_map_link,
        # Racks are drawn as squares, everything else as round pins.
        'square': type_label == 'dcim.rack',
        'icon': marker.icon or _default_icon(obj, type_label, role),
        'color': f'#{marker.color}' if marker.color else None,
        'status': status_color or ('secondary' if obj is not None else None),
        # The device health dot (setting `device_health`), or None.
        'health': _health(obj, type_label, health_config),
        # The device's role, for the role filter in the sidebar.
        'role': role,
        'edit_url': reverse('plugins:netbox_map:mapmarker_edit', args=[marker.pk]),
    }


def _default_icon(obj, type_label, role):
    """
    The icon of a marker without one of its own. A device gets its role's
    icon (role_icons.py), but only when the user may see the role, so that
    the icon never tells more than the role filter does.
    """
    if type_label == 'dcim.device':
        return role['icon'] if role else role_icons.DEVICE_ICON
    return DEFAULT_ICONS.get(type_label, OBJECT_ICON if obj is not None else LABEL_ICON)


def _health(obj, type_label, config=None):
    """The health dot of a device marker; other markers have none."""
    if obj is None or type_label != 'dcim.device':
        return None
    if config is None:
        config = health.settings()
    return health.device_health(obj, config) if config else None


def _role(obj, user, visible=None, chosen_icons=None):
    """
    A device marker's role as {id, name, color, icon}, or None. A role the
    user may not view is left out, so its name never reaches the page.
    `chosen_icons` is role_icons.chosen_icons(); None: read it here.
    """
    role = getattr(obj, 'role', None) if isinstance(obj, Device) else None
    if role is None or not sees(role, user, visible):
        return None
    return {
        'id': role.pk, 'name': role.name, 'color': f'#{role.color}' if role.color else None,
        # The icon devices with this role get on the map, shown in the role filter.
        'icon': role_icons.role_icon(role, chosen_icons),
    }


def _overlay(overlay):
    return {
        'id': overlay.pk,
        'name': overlay.name,
        'url': overlay.image_url,
        'opacity': overlay.opacity,
        'weight': overlay.weight,
        'width': overlay.image_width,
        'height': overlay.image_height,
        'bounds': [[overlay.y_min, overlay.x_min], [overlay.y_max, overlay.x_max]] if overlay.is_placed else None,
        'edit_url': reverse('plugins:netbox_map:mapoverlay_edit', args=[overlay.pk]),
    }


def route_object(shape, user, visible=None):
    """The cable, cable bundle, circuit or wireless link `shape` is the route of, if the user may see it."""
    obj = shape.object if shape.object_type_id else None
    return obj if sees(obj, user, visible) else None


def route_name(route):
    """
    A route's name where routes are listed. Cables and wireless links get
    both ends after their label or SSID: labels are often only a port
    number, the same on every panel, and many links share one SSID.
    """
    if isinstance(route, Cable):
        return cable_search.name(route)
    if isinstance(route, WirelessLink):
        return wireless_search.name(route)
    return str(route)


def _shape(shape, user, visible=None):
    route = route_object(shape, user, visible)
    link = shape.link if sees(shape.link, user, visible) else None
    return {
        'id': shape.pk,
        'kind': shape.kind,
        'label': shape.label,
        # Shown when the mouse rests on the shape.
        'description': describe(shape, route),
        'color': f'#{shape.color}',
        'points': shape.points,
        'radius': shape.radius,
        'level': shape.level,
        'ends': shape.ends or {},
        'smooth': shape.smooth or [],
        'label_position': shape.label_position,
        'link_url': link.get_absolute_url() if link else None,
        'link_name': link.name if link else None,
        # The route's object: 'app.model:id', its kind and name, and its status
        # color for drawing the line when the cable has no color of its own.
        'object': f'{shape.object_type.app_label}.{shape.object_type.model}:{shape.object_id}' if route else None,
        'route_type': str(shape.object_type.name).title() if route else None,
        'route_name': route_name(route) if route else None,
        'route_url': route.get_absolute_url() if route else None,
        'route_color': f'#{route.color}' if getattr(route, 'color', '') else None,
        'status': route.get_status_color() if route is not None and hasattr(route, 'get_status_color') else None,
        # Drawn dotted, straight between its ends, apart from cable lanes.
        'wireless': isinstance(route, WirelessLink),
        'edit_url': reverse('plugins:netbox_map:mapshape_edit', args=[shape.pk]),
    }


# What the editor's right-click menu can add, and the REST API it searches.
SEARCHABLE = {
    'device': ('dcim.device', 'dcim-api:device-list', 'dcim.view_device'),
    'rack': ('dcim.rack', 'dcim-api:rack-list', 'dcim.view_rack'),
    'map': ('netbox_map.map', 'plugins-api:netbox_map-api:map-list', 'netbox_map.view_map'),
    # What a drawn cable route can be tied to.
    # Cables are searched by both ends, not by label alone (cable_search.py).
    'cable': ('dcim.cable', 'plugins-api:netbox_map-api:cable_search', 'dcim.view_cable'),
    'cablebundle': ('dcim.cablebundle', 'dcim-api:cablebundle-list', 'dcim.view_cablebundle'),
    'circuit': ('circuits.circuit', 'circuits-api:circuit-list', 'circuits.view_circuit'),
    # Wireless links too, by both ends (wireless_search.py).
    'wirelesslink': (
        'wireless.wirelesslink', 'plugins-api:netbox_map-api:wireless_search', 'wireless.view_wirelesslink',
    ),
}
# Searches limited to the map's region, site or location.
SCOPED_SEARCHES = ('device', 'rack')

# The REST API filter for objects inside a map's region, site group, site or location.
SCOPE_FILTERS = {'region': 'region_id', 'sitegroup': 'site_group_id', 'site': 'site_id', 'location': 'location_id'}


def marker_data(marker, user):
    """One marker as map.js draws it (used by the editor after adding one)."""
    return _marker(marker, user)


def _place_groups(scope, user):
    """
    The groups the right-click menu lists first for a map in `scope`: the
    objects in that place, and for a location also those at its site that
    have no location yet (often new devices). Each is {filter: the REST API
    filter, heading: shown above the group, or None}.
    """
    model = scope._meta.model_name
    groups = [{'filter': urlencode({SCOPE_FILTERS[model]: scope.pk}), 'heading': None}]
    if isinstance(scope, Location):
        site = scope.site
        groups.append({
            'filter': urlencode({'site_id': site.pk, 'location_id': 'null'}),
            'heading': (_('In {site}, without a location').format(site=site) if sees(site, user)
                        else _('Without a location')),
        })
    return groups


def _search_sources(map_, user):
    """
    Where the right-click menu looks for devices, racks and maps. For a map
    in a region, site group, site or location (its own, or a parent map's),
    devices and racks get `groups` (_place_groups()): the menu lists only
    those until the user types, and then lists them first, before the
    others under `other_heading`.
    """
    sources = {}
    scope = locations.effective_scope(map_)
    if scope is not None and scope._meta.model_name not in SCOPE_FILTERS:
        scope = None
    place = str(scope) if scope is not None and sees(scope, user) else None
    for kind, (object_type, viewname, permission) in SEARCHABLE.items():
        if not user.has_perm(permission):
            continue
        sources[kind] = {'type': object_type, 'url': reverse(viewname)}
        if scope is not None and kind in SCOPED_SEARCHES:
            sources[kind].update(
                groups=_place_groups(scope, user),
                other_heading=_('Not in {place}').format(place=place) if place else _('Other places'),
                empty=(_('None in {place}. Type to search everywhere.').format(place=place) if place
                       else _('None here. Type to search everywhere.')),
            )
    if 'cable' in sources:
        # The cable search can be narrowed to cables with a given type of end.
        sources['cable']['filters'] = cable_search.end_filters()
    return sources


def _place(map_, user):
    """
    Where the map is, for the sidebar: its parent maps from the top down,
    then the region, site or location it is assigned to. Only what the user
    may see.
    """
    steps = []  # (object, its kind)
    ancestor = map_.parent
    while ancestor is not None and len(steps) < 20:
        steps.insert(0, (ancestor, 'map'))
        ancestor = ancestor.parent
    scope = map_.scope if map_.scope_type_id else None
    if scope is not None:
        # A location's site, a site's region: one step up says where it is.
        site = getattr(scope, 'site', None)
        if site is not None:
            steps.append((site, 'site'))
        steps.append((scope, map_.scope_type.model))
    visible = visible_objects([obj for obj, kind in steps], user)
    return [
        {'label': str(obj), 'url': obj.get_absolute_url(), 'kind': kind}
        for obj, kind in steps if sees(obj, user, visible)
    ]


def map_data(map_, request, highlight=None):
    """Everything assets/map.js needs to draw `map_` for this request's user."""
    user = request.user
    # Objects come in one query per kind (prefetch), and so do the checks
    # of which of them the user may see.
    markers = list(
        MapMarker.objects.restrict(user, 'view').filter(map=map_)
        .select_related('object_type').prefetch_related('object')
    )
    shapes = list(map_.shapes.restrict(user, 'view').select_related('link', 'object_type').prefetch_related('object'))
    # Device roles for the role filter, in one query for all devices.
    devices = [m.object for m in markers if isinstance(m.object, Device)]
    prefetch_related_objects(devices, 'role')
    visible = visible_objects(
        [m.object for m in markers if m.object_type_id] + [s.object for s in shapes if s.object_type_id]
        + [s.link for s in shapes if s.link_id] + [d.role for d in devices], user
    )
    # The ends of cable and wireless routes, named by route_name(), in a fixed number of queries.
    cable_search.prefetch_ends(s.object for s in shapes if isinstance(s.object, Cable))
    wireless_search.prefetch_ends(s.object for s in shapes if isinstance(s.object, WirelessLink))
    health_config = health.settings() or {}
    chosen_icons = role_icons.chosen_icons()
    markers = [
        data for data in (_marker(marker, user, visible, health_config, chosen_icons) for marker in markers) if data
    ]
    return_url = map_.get_absolute_url()
    return {
        'id': map_.pk,
        'name': map_.name,
        'url': map_.get_absolute_url(),
        'image_only': map_.base_layer == BaseLayerChoices.IMAGE,
        'tiles': tile_settings(),
        'overlays': [_overlay(overlay) for overlay in map_.overlays.restrict(user, 'view')],
        'markers': markers,
        'shapes': [_shape(shape, user, visible) for shape in shapes],
        'default_view': (
            {'x': map_.default_x, 'y': map_.default_y, 'zoom': map_.default_zoom} if map_.has_default_view else None
        ),
        'rotation': map_.rotation,
        'layer_offsets': map_.layer_offsets or {},
        # What the sidebar's Show switches hide when the map opens (Map.default_hidden).
        'default_hidden': map_.default_hidden or [],
        'default_colors': default_colors(),
        'place': _place(map_, user),
        'submaps': [
            {'name': child.name, 'url': child.get_absolute_url()}
            for child in map_.children.restrict(user, 'view').order_by('name')
        ],
        'highlight': highlight,
        # The editor's rights and addresses.
        'can': {
            name: user.has_perm(f'netbox_map.{action}_{model}')
            for name, action, model in (
                ('add_marker', 'add', 'mapmarker'), ('change_marker', 'change', 'mapmarker'),
                ('delete_marker', 'delete', 'mapmarker'), ('delete_overlay', 'delete', 'mapoverlay'),
                ('add_shape', 'add', 'mapshape'), ('change_shape', 'change', 'mapshape'),
                ('delete_shape', 'delete', 'mapshape'), ('add_overlay', 'add', 'mapoverlay'),
                ('change_overlay', 'change', 'mapoverlay'), ('change_map', 'change', 'map'),
            )
        },
        'api': {
            'markers': reverse('plugins-api:netbox_map-api:mapmarker-list'),
            'shapes': reverse('plugins-api:netbox_map-api:mapshape-list'),
            'overlays': reverse('plugins-api:netbox_map-api:mapoverlay-list'),
            'map': reverse('plugins-api:netbox_map-api:map-detail', args=[map_.pk]),
            # Cables in NetBox between racks and devices on the map (cable_suggestions.py).
            'cable_suggestions': reverse('plugins-api:netbox_map-api:map-cable-suggestions', args=[map_.pk]),
            'hide_suggestions': reverse('plugins-api:netbox_map-api:map-hide-cable-suggestions', args=[map_.pk]),
            # The location a newly added device without one can get (locations.py); 0 stands for the marker.
            'marker_location': reverse('plugins-api:netbox_map-api:marker_location', args=[0]),
        },
        'add_marker_url': reverse('plugins:netbox_map:mapmarker_add') + '?' + urlencode(
            # Back to the editor, to go on editing.
            {'map': map_.pk, 'return_url': f'{return_url}?edit=1'}
        ),
        'return_url': return_url,
        'search': _search_sources(map_, user),
        # The address of one marker's data; map.js puts the marker's ID in place of the 0.
        'marker_data_url': reverse('plugins:netbox_map:marker_data', args=[0]),
        # The card shown when the mouse rests on a marker, addressed the same way.
        'marker_card_url': reverse('plugins:netbox_map:marker_card', args=[0]),
        'shape_card_url': reverse('plugins:netbox_map:shape_card', args=[0]),
        # NetBox's CSRF cookie is HttpOnly, so the editor gets the token here.
        'csrf_token': get_token(request),
    }
