"""
Where a map is in NetBox, and which location a device placed on it is in.

A map is assigned to a region, site group, site or location (its scope).
A submap without one of its own is in its parent map's place. A device
added to a map without a location of its own can be given the narrowest
location the map knows for that spot: the location of a map that an area
under the marker opens, or else the map's own location.
"""
import math

from django.db import transaction

from dcim.models import Device, Location

from .choices import BaseLayerChoices, ShapeKindChoices

# Meters per degree of latitude, near enough for areas the size of a campus.
METERS_PER_DEGREE = 111_320
# How far up the chain of parent maps to look. Map.clean() rules out loops.
MAX_DEPTH = 20


def effective_scope(map_):
    """
    The map's region, site group, site or location, or that of its nearest
    parent map that has one. None when no map up the chain has one.
    """
    current, depth = map_, 0
    while current is not None and depth < MAX_DEPTH:
        if current.scope_type_id and current.scope_id:
            return current.scope
        current, depth = current.parent, depth + 1
    return None


def _inside_polygon(x, y, points):
    """Whether (x, y) is inside the polygon of [x, y] points (ray casting)."""
    inside = False
    count = len(points)
    for i in range(count):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % count]
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def _inside_circle(x, y, shape, world):
    """
    Whether (x, y) is inside a circle shape. Its radius is in meters on a
    world map (x is longitude, y latitude) and in pixels on an image map.
    """
    cx, cy = shape.points[0]
    dx, dy = x - cx, y - cy
    if world:
        dx *= METERS_PER_DEGREE * math.cos(math.radians(cy))
        dy *= METERS_PER_DEGREE
    return math.hypot(dx, dy) <= (shape.radius or 0)


def _contains(shape, x, y, world):
    if shape.kind == ShapeKindChoices.AREA and len(shape.points) >= 3:
        return _inside_polygon(x, y, shape.points)
    if shape.kind == ShapeKindChoices.CIRCLE and shape.points:
        return _inside_circle(x, y, shape, world)
    return False


def locations_at(map_, x, y):
    """
    Every location the map knows for the spot (x, y): its own (or a parent
    map's) location, and the location of each map that an area or circle
    under the spot opens.
    """
    found = []
    scope = effective_scope(map_)
    if isinstance(scope, Location):
        found.append(scope)
    if x is None or y is None:
        return found
    world = map_.base_layer == BaseLayerChoices.WORLD
    shapes = map_.shapes.filter(
        kind__in=(ShapeKindChoices.AREA, ShapeKindChoices.CIRCLE), link__isnull=False,
    ).select_related('link')
    for shape in shapes:
        if _contains(shape, x, y, world):
            linked = effective_scope(shape.link)
            if isinstance(linked, Location):
                found.append(linked)
    return found


def suggested_location(marker, user):
    """
    The location to offer for a device marker whose device has none, or
    None: when the marker is not a device, the device already has a
    location, the user may not change the device or see the location, or
    the location would not be valid for the device (another site, or a
    rack in another location).
    """
    device = marker.object
    if not isinstance(device, Device) or device.location_id:
        return None
    if not Device.objects.restrict(user, 'change').filter(pk=device.pk).exists():
        return None
    visible = set(Location.objects.restrict(user, 'view').values_list('pk', flat=True))
    candidates = [
        location for location in locations_at(marker.map, marker.x, marker.y)
        if location.pk in visible and location.site_id == device.site_id
        # A racked device must be in its rack's location.
        and (device.rack_id is None or device.rack.location_id == location.pk)
    ]
    if not candidates:
        return None
    # The narrowest: the one deepest in the tree of locations.
    return max(candidates, key=lambda location: location.level)


def set_location(device, location, user):
    """
    Gives `device` the location, with NetBox's own checks and change log.
    Checks again inside the transaction that the user may change the device,
    as NetBox's forms do. Raises ValidationError or Device.DoesNotExist.
    """
    with transaction.atomic():
        device = Device.objects.restrict(user, 'change').select_for_update().get(pk=device.pk)
        device.snapshot()
        device.location = location
        device.full_clean()
        device.save()
        # The changed device must still be one the user may change.
        Device.objects.restrict(user, 'change').get(pk=device.pk)
    return device
