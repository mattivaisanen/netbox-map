"""
Wireless links named by what they connect, and the wireless link search of
the map editor's route picker and the "Route of" field.

A wireless link's own name is its SSID, often the same for many links, or
none at all ("#12"). Like cables (cable_search.py), links are shown and
found by both ends: the device and interface on each side, and where those
devices are. Every word of the query must match the SSID, the description
or one end's device, interface, rack, location or site.
"""
from django.db.models import Case, IntegerField, Q, Value, When, prefetch_related_objects
from django.utils.translation import gettext as _

from .cable_search import ARROW, DOT, MAX_WORDS

# Both ends, the devices on them and where those are.
END_RELATIONS = tuple(
    f'interface_{side}__device__{place}' for side in 'ab' for place in ('site', 'location', 'rack')
)

# What a wireless link end can be "near" (see search()): object type -> the
# path from an end's device to that object.
NEAR_FIELDS = {
    'dcim.device': '',
    'dcim.rack': '__rack',
    'dcim.location': '__location',
    'dcim.site': '__site',
}


def parse_near(values):
    """
    The objects a link is drawn between, from 'app.model:id' strings (the
    markers at the ends of a drawn line): [(path, id)], at most two.
    Others (junctions, maps, malformed values) are left out.
    """
    near = []
    for value in values:
        type_label, _sep, pk = value.partition(':')
        if type_label in NEAR_FIELDS and pk.isdigit() and len(pk) < 19:
            near.append((NEAR_FIELDS[type_label], int(pk)))
    return near[:2]


def _end_at(side, path, pk):
    """Links whose end on `side` ('a' or 'b') is a device at that device, rack, location or site."""
    return Q(**{f'_interface_{side}_device{path}': pk})


def _either_end_at(path, pk):
    return _end_at('a', path, pk) | _end_at('b', path, pk)


def _word_match(word):
    """Links matching one word of the query."""
    match = Q(ssid__icontains=word) | Q(description__icontains=word) | _id_match(word)
    for side in 'ab':
        for field in ('name', 'device__name', 'device__rack__name', 'device__location__name', 'device__site__name'):
            match |= Q(**{f'interface_{side}__{field}__icontains': word})
    return match


def _id_match(word):
    """A link by its ID, written "#12" as NetBox names a link with no SSID."""
    number = word[1:]
    return Q(pk=int(number)) if word.startswith('#') and number.isdigit() and len(number) < 19 else Q(pk__in=[])


def search(queryset, query, near=()):
    """
    The wireless links in `queryset` matching every word of `query`. `near`
    (from parse_near()) lists the objects a link is drawn between: links
    between them are suggested first.
    """
    words = query.split()[:MAX_WORDS]
    for word in words:
        queryset = queryset.filter(_word_match(word))
    # The order, best first:
    # 0. Links between both objects the line is drawn between (suggested).
    # 1. Links whose SSID (or #ID) is a word of the query.
    # 2. Links with an end at one of those objects.
    # 3. The rest, oldest first.
    ranks = []
    if len(near) == 2:
        (path_1, pk_1), (path_2, pk_2) = near
        between = (
            (_end_at('a', path_1, pk_1) & _end_at('b', path_2, pk_2))
            | (_end_at('a', path_2, pk_2) & _end_at('b', path_1, pk_1))
        )
        ranks.append(When(between, then=Value(0)))
    if words:
        exact = Q()
        for word in words:
            exact |= Q(ssid__iexact=word) | _id_match(word)
        ranks.append(When(exact, then=Value(1)))
    if near:
        one = Q()
        for path, pk in near:
            one |= _either_end_at(path, pk)
        ranks.append(When(one, then=Value(2)))
    if ranks:
        queryset = queryset.annotate(
            rank=Case(*ranks, default=Value(3), output_field=IntegerField()),
        ).order_by('rank', 'pk')
    return queryset.select_related(*END_RELATIONS)


def prefetch_ends(links):
    """Loads the ends of already fetched `links` in a fixed number of queries."""
    prefetch_related_objects(list(links), *END_RELATIONS)


def _end_text(interface):
    """One end: "ap-01 wlan0"."""
    return f'{interface.device} {interface.name}'


def _end_place(interface):
    """Where one end is: "Site / Rack", or the site alone."""
    device = interface.device
    parts = [str(part) for part in (device.site, device.rack or device.location) if part is not None]
    return ' / '.join(parts) or None


def ends(link):
    """Both ends of a link: "ap-01 wlan0 ↔ cpe-02 wlan0"."""
    return _end_text(link.interface_a) + ARROW + _end_text(link.interface_b)


def name(link):
    """A link's name where links are listed (map sidebar, popups): "SSID · ap-01 wlan0 ↔ cpe-02 wlan0"."""
    return f'{link}{DOT}{ends(link)}'


def describe(link):
    """
    A link as the route picker lists it: `display` is both ends, `detail`
    the link's own name and where the ends are.
    """
    places = []
    for interface in (link.interface_a, link.interface_b):
        place = _end_place(interface)
        if place and place not in places:
            places.append(place)
    return {
        'id': link.pk,
        'display': ends(link),
        'detail': DOT.join([_('Wireless link {name}').format(name=link), *places]),
        'url': link.get_absolute_url(),
        # Runs between both objects the line is drawn between (search()'s rank 0).
        'suggested': getattr(link, 'rank', None) == 0,
    }
