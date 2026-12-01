"""
Cables NetBox already knows about between racks and devices on a map,
offered to the map editor as routes to draw.

When two racks are on a map and NetBox has cables between them (patch panel
to patch panel, switch to switch), the editor can list those cables and
draw each one as a line between the two markers. Cables are found through
NetBox's CableTermination, which keeps each end's device and rack, so a
cable between two devices in two placed racks is found even when the
devices themselves aren't on the map.

Nothing is written here: this only reads. The editor saves the lines it
draws through the REST API like any other line.
"""
from collections import defaultdict

from django.contrib.contenttypes.models import ContentType
from django.db.models import Q
from django.utils.translation import ngettext

from dcim.models import Cable, CableBundle, CableTermination, Device, Rack

from . import cable_search

# Cables looked at, at most. A map with more cables than this between its
# racks lists the first ones; the rest show up once these are drawn.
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
    racks = {pk: racks[pk] for pk in Rack.objects.restrict(user, 'view').filter(pk__in=racks).values_list('pk', flat=True)}
    devices = {
        pk: devices[pk] for pk in Device.objects.restrict(user, 'view').filter(pk__in=devices).values_list('pk', flat=True)
    }
    return racks, devices


def _routed(map_):
    """IDs of the cables and cable bundles that already have a line on the map."""
    routed = defaultdict(set)
    for model in (Cable, CableBundle):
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
    Cables between two markers of `map_` with no line on the map yet,
    grouped by the pair of markers they connect, most cables first:

        [{"a": <marker id>, "b": <marker id>, "cables": <count>,
          "routes": [{"type": "dcim.cable", "id": .., "display": .., "detail": .., "url": ..}, ...]}]

    Cables of one cable bundle that all run between the same pair are
    offered as the bundle, one route for all of them.
    """
    racks, devices = _anchors(map_, user)
    if len(racks) + len(devices) < 2:
        return []
    routed = _routed(map_)
    visible = (
        Cable.objects.restrict(user, 'view')
        .exclude(pk__in=routed[Cable])
        .exclude(bundle_id__in=routed[CableBundle])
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
        group = groups.setdefault(key, {'a': key[0], 'b': key[1], 'cables': 0, 'routes': []})
        group['cables'] += 1
        if cable.bundle_id in visible_bundles and len(bundle_pairs[cable.bundle_id]) == 1:
            bundled[(key, cable.bundle)].append(cable)
        else:
            group['routes'].append(_route(cable))
    for (key, bundle), members in bundled.items():
        groups[key]['routes'].insert(0, _bundle_route(bundle, len(members)))
    return sorted(groups.values(), key=lambda group: (-group['cables'], group['a'], group['b']))

