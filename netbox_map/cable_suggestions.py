"""
Cables and wireless links NetBox already knows about between racks and
devices on a map, offered to the map editor as routes to draw.

When two racks are on a map and NetBox has cables between them (patch panel
to patch panel, switch to switch), the editor can list those cables and
draw each one as a line between the two markers. Cables are found through
NetBox's CableTermination, which keeps each end's device and rack, so a
cable between two devices in two placed racks is found even when the
devices themselves aren't on the map. Wireless links are found the same
way through the device NetBox keeps for each end.

A suggestion the user hides is kept on the map (Map.hidden_suggestions)
and never listed again until it is shown again; set_hidden() is the only
thing here that writes. The editor saves the lines it draws through the
REST API like any other line.

Cables with an end on a front port (patch cords) are left out unless the
`suggest_front_ports` setting is on: most people draw the trunks between
patch panels, not every patch cord.
"""
from collections import defaultdict

from django.contrib.contenttypes.models import ContentType
from django.db.models import Q
from django.utils.translation import ngettext

from dcim.models import Cable, CableBundle, CableTermination, Device, FrontPort, Rack
from netbox.plugins import get_plugin_config
from wireless.models import WirelessLink

from . import cable_search, wireless_search

# Cables looked at, at most. A map with more cables than this between its
# racks lists the first ones; the rest show up once these are drawn. The
# same for wireless links.
MAX_CABLES = 500


def _anchors(map_, user):
    """
    The map's placed rack and device markers the user may see, as
    {rack id: marker id} and {device id: marker id}.
    """
    racks, devices = {}, {}
    rack_type = ContentType.objects.get_for_model(Rack)
    device_type = ContentType.objects.get_for_model(Device)
    markers = map_.markers.restrict(user, 'view').filter(
        object_type__in=(rack_type, device_type), x__isnull=False, y__isnull=False,
    ).values_list('pk', 'object_type_id', 'object_id')
    for pk, type_id, object_id in markers:
        (racks if type_id == rack_type.pk else devices)[object_id] = pk
    # Only racks and devices the user may see can tell where a cable goes.
    visible_racks = Rack.objects.restrict(user, 'view').filter(pk__in=racks).values_list('pk', flat=True)
    visible_devices = Device.objects.restrict(user, 'view').filter(pk__in=devices).values_list('pk', flat=True)
    racks = {pk: racks[pk] for pk in visible_racks}
    devices = {pk: devices[pk] for pk in visible_devices}
    return racks, devices


# Suggestion type (as the API names it) -> model.
TYPES = {'dcim.cable': Cable, 'dcim.cablebundle': CableBundle, 'wireless.wirelesslink': WirelessLink}


def _hidden(map_):
    """{model: set of IDs} of the suggestions hidden on the map."""
    stored = map_.hidden_suggestions or {}
    return {model: set(stored.get(name, ())) for name, model in TYPES.items()}


def _routed(map_):
    """IDs of the cables, cable bundles and wireless links that already have a line on the map."""
    routed = defaultdict(set)
    for model in (Cable, CableBundle, WirelessLink):
        object_type = ContentType.objects.get_for_model(model)
        routed[model] = set(map_.shapes.filter(object_type=object_type).values_list('object_id', flat=True))
    return routed


def _pairs(cables, racks, devices):
    """
    {cable id: (marker id of end A, marker id of end B)} for the cables
    whose two ends are at two different markers. An end on a device that has
    its own marker is at that marker, else at its rack's marker.
    """
    sides = defaultdict(dict)  # cable id -> {'A': marker id, 'B': marker id}
    ends = CableTermination.objects.filter(
        Q(_rack_id__in=racks) | Q(_device_id__in=devices), cable__in=cables,
    ).values_list('cable_id', 'cable_end', '_device_id', '_rack_id')
    for cable_id, side, device_id, rack_id in ends:
        marker = devices.get(device_id) or racks.get(rack_id)
        if marker:
            sides[cable_id].setdefault(side, marker)
    return {
        cable_id: (side['A'], side['B'])
        for cable_id, side in sides.items()
        if side.get('A') and side.get('B') and side['A'] != side['B']
    }


def _wireless_pairs(links, racks, devices):
    """
    {link id: (marker id of end A, marker id of end B)} for the wireless
    links whose two ends are at two different markers, the same way as
    _pairs(): a device's own marker, else its rack's.
    """
    pairs = {}
    ends = links.filter(
        Q(_interface_a_device__in=devices) | Q(_interface_a_device__rack__in=racks),
        Q(_interface_b_device__in=devices) | Q(_interface_b_device__rack__in=racks),
    ).values_list(
        'pk', '_interface_a_device_id', '_interface_a_device__rack_id',
        '_interface_b_device_id', '_interface_b_device__rack_id',
    )
    for pk, device_a, rack_a, device_b, rack_b in ends[:MAX_CABLES]:
        a = devices.get(device_a) or racks.get(rack_a)
        b = devices.get(device_b) or racks.get(rack_b)
        if a and b and a != b:
            pairs[pk] = (a, b)
    return pairs


def _route(cable):
    """One cable as a suggested route, named the way the route picker names it."""
    described = cable_search.describe(cable)
    return {'type': 'dcim.cable', **described}


def _bundle_route(bundle, count):
    """A cable bundle as one suggested route for `count` of its cables."""
    return {
        'type': 'dcim.cablebundle',
        'id': bundle.pk,
        'display': str(bundle),
        'detail': ngettext('Cable bundle, {count} cable', 'Cable bundle, {count} cables', count).format(count=count),
        'url': bundle.get_absolute_url(),
    }


def suggestions(map_, user):
    """
    Cables and wireless links between two markers of `map_` with no line
    on the map yet, grouped by the pair of markers they connect, most first:

        [{"a": <marker id>, "b": <marker id>, "cables": <count>, "wireless": <count>,
          "routes": [{"type": "dcim.cable", "id": .., "display": .., "detail": .., "url": ..}, ...]}]

    Cables of one cable bundle that all run between the same pair are
    offered as the bundle, one route for all of them. Wireless links
    ("type": "wireless.wirelesslink") come after the cables.
    """
    racks, devices = _anchors(map_, user)
    if len(racks) + len(devices) < 2:
        return []
    routed = _routed(map_)
    hidden = _hidden(map_)
    visible = (
        Cable.objects.restrict(user, 'view')
        .exclude(pk__in=routed[Cable] | hidden[Cable])
        .exclude(bundle_id__in=routed[CableBundle] | hidden[CableBundle])
    )
    if not get_plugin_config('netbox_map', 'suggest_front_ports'):
        # Patch cords: any cable with an end on a front port.
        front_port = ContentType.objects.get_for_model(FrontPort)
        visible = visible.exclude(
            pk__in=CableTermination.objects.filter(termination_type=front_port).values('cable_id')
        )
    pairs = _pairs(visible, racks, devices)
    cables = list(
        visible.filter(pk__in=list(pairs)[:MAX_CABLES]).select_related('bundle').order_by('pk')
    )
    cable_search.prefetch_ends(cables)

    # Bundles whose cables here all run between one pair, and the user may see.
    bundle_pairs = defaultdict(set)
    for cable in cables:
        if cable.bundle_id:
            bundle_pairs[cable.bundle_id].add(frozenset(pairs[cable.pk]))
    visible_bundles = set(
        CableBundle.objects.restrict(user, 'view').filter(pk__in=bundle_pairs).values_list('pk', flat=True)
    )

    groups = {}
    bundled = defaultdict(list)  # (pair key, bundle) -> its cables
    for cable in cables:
        a, b = pairs[cable.pk]
        key = (min(a, b), max(a, b))
        group = groups.setdefault(key, {'a': key[0], 'b': key[1], 'cables': 0, 'wireless': 0, 'routes': []})
        group['cables'] += 1
        if cable.bundle_id in visible_bundles and len(bundle_pairs[cable.bundle_id]) == 1:
            bundled[(key, cable.bundle)].append(cable)
        else:
            group['routes'].append(_route(cable))
    for (key, bundle), members in bundled.items():
        groups[key]['routes'].insert(0, _bundle_route(bundle, len(members)))

    # Wireless links, after the cables of their pair.
    links = WirelessLink.objects.restrict(user, 'view').exclude(pk__in=routed[WirelessLink] | hidden[WirelessLink])
    wireless_pairs = _wireless_pairs(links, racks, devices)
    links = list(
        links.filter(pk__in=list(wireless_pairs)).select_related(*wireless_search.END_RELATIONS).order_by('pk')
    )
    for link in links:
        a, b = wireless_pairs[link.pk]
        key = (min(a, b), max(a, b))
        group = groups.setdefault(key, {'a': key[0], 'b': key[1], 'cables': 0, 'wireless': 0, 'routes': []})
        group['wireless'] += 1
        group['routes'].append({'type': 'wireless.wirelesslink', **wireless_search.describe(link)})
    return sorted(groups.values(), key=lambda group: (-group['cables'] - group['wireless'], group['a'], group['b']))



def hidden_routes(map_, user):
    """
    The suggestions hidden on `map_` that the user may see, as routes
    ({"type", "id", "display", "detail", "url"}), so they can be shown again.
    """
    hidden = _hidden(map_)
    cables = list(Cable.objects.restrict(user, 'view').filter(pk__in=hidden[Cable]).order_by('pk'))
    cable_search.prefetch_ends(cables)
    routes = [
        _bundle_route(bundle, Cable.objects.filter(bundle=bundle).count())
        for bundle in CableBundle.objects.restrict(user, 'view').filter(pk__in=hidden[CableBundle]).order_by('pk')
    ]
    routes += [_route(cable) for cable in cables]
    routes += [
        {'type': 'wireless.wirelesslink', **wireless_search.describe(link)}
        for link in WirelessLink.objects.restrict(user, 'view').filter(pk__in=hidden[WirelessLink])
        .select_related(*wireless_search.END_RELATIONS).order_by('pk')
    ]
    return routes


def set_hidden(map_, routes, hidden):
    """
    Hides (`hidden` true) or shows again the given routes
    ([{"type": "dcim.cable", "id": 12}, ...]) on `map_`, and saves the map
    with a change log entry. Unknown types are ignored.
    """
    stored = {name: set(ids) for name, ids in (map_.hidden_suggestions or {}).items() if name in TYPES}
    for route in routes:
        name, pk = route.get('type'), route.get('id')
        if name not in TYPES or not isinstance(pk, int) or isinstance(pk, bool):
            continue
        ids = stored.setdefault(name, set())
        (ids.add if hidden else ids.discard)(pk)
    map_.snapshot()
    # Sorted lists, and no empty types, so the stored value stays tidy.
    map_.hidden_suggestions = {name: sorted(ids) for name, ids in stored.items() if ids}
    map_.full_clean()
    map_.save()
