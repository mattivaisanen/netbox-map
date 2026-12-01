"""
Cables named by what they connect, and the cable search of the map editor's
route picker and the "Route of" field.

Many cables have short labels such as "1" to "48" (patch panel ports), or
none at all, so a cable's own name tells cables apart badly. This search
shows each cable by what it connects (device and port on both ends, and
where they are) and matches those too. Every word of the query must match
the cable's label or description, or one of its ends: the device, port,
rack, location or site. "sw01 24" finds cable 24 on sw01.
"""
from django.contrib.contenttypes.models import ContentType
from django.db.models import Case, IntegerField, Prefetch, Q, Value, When, prefetch_related_objects
from django.utils.translation import gettext as _
from django.utils.translation import gettext_lazy

from circuits.models import CircuitTermination
from dcim.models import (
    CableTermination,
    ConsolePort,
    ConsoleServerPort,
    FrontPort,
    Interface,
    PowerFeed,
    PowerOutlet,
    PowerPort,
    RearPort,
)

# Cable ends with a name of their own, matched by that name.
NAMED_ENDS = (Interface, FrontPort, RearPort, ConsolePort, ConsoleServerPort, PowerPort, PowerOutlet, PowerFeed)

# The picker's "ends" filter: a cable is listed when at least one of its
# ends is of one of these types. Key: (label, models).
END_FILTERS = {
    'interface': (gettext_lazy('Interfaces'), (Interface,)),
    'frontport': (gettext_lazy('Front ports'), (FrontPort,)),
    'rearport': (gettext_lazy('Rear ports'), (RearPort,)),
    'console': (gettext_lazy('Console ports'), (ConsolePort, ConsoleServerPort)),
    'power': (gettext_lazy('Power ports, outlets and feeds'), (PowerPort, PowerOutlet, PowerFeed)),
    'circuit': (gettext_lazy('Circuits'), (CircuitTermination,)),
}

# Words of a query used at most: each one adds a subquery.
MAX_WORDS = 5

# Between the two ends of a cable in its description.
ARROW = ' ↔ '
# Between a cable's label and its ends, or its label and places.
DOT = ' · '


def _end_matches(word):
    """Cable ends (CableTerminations) that match one word."""
    match = (
        Q(_device__name__icontains=word) | Q(_rack__name__icontains=word)
        | Q(_location__name__icontains=word) | Q(_site__name__icontains=word)
    )
    for model in NAMED_ENDS:
        match |= Q(
            termination_type=ContentType.objects.get_for_model(model),
            termination_id__in=model.objects.filter(name__icontains=word).values('pk'),
        )
    # A circuit's end is matched by the circuit ID.
    match |= Q(
        termination_type=ContentType.objects.get_for_model(CircuitTermination),
        termination_id__in=CircuitTermination.objects.filter(circuit__cid__icontains=word).values('pk'),
    )
    return CableTermination.objects.filter(match).values('cable_id')


def _ends_prefetch():
    """What describing a cable reads: both ends and their places."""
    return (
        Prefetch('terminations', queryset=CableTermination.objects.select_related(
            '_device', '_rack', '_location', '_site',
        )),
        'terminations__termination',
    )


def end_filters():
    """The "ends" filter's choices for the picker: [{'value', 'label'}]."""
    return [{'value': key, 'label': str(label)} for key, (label, _models) in END_FILTERS.items()]


def search(queryset, query, end=''):
    """
    The cables in `queryset` matching every word of `query`. `end` (a key of
    END_FILTERS; unknown keys are ignored) keeps only cables with at least
    one end of that type.
    """
    if end in END_FILTERS:
        types = [ContentType.objects.get_for_model(model) for model in END_FILTERS[end][1]]
        queryset = queryset.filter(
            pk__in=CableTermination.objects.filter(termination_type__in=types).values('cable_id'),
        )
    words = query.split()[:MAX_WORDS]
    for word in words:
        queryset = queryset.filter(
            Q(label__icontains=word) | Q(description__icontains=word) | Q(pk__in=_end_matches(word))
            | _id_match(word)
        )
    if words:
        # Cables whose label (or #ID) is a word of the query come first,
        # then labels starting with one, then the rest. Without this, "24"
        # lists every cable on a port or device with 24 in its name first, and
        # the cable labelled 24 can fall past the end of the list.
        exact = Q()
        starts = Q()
        for word in words:
            exact |= Q(label__iexact=word) | _id_match(word)
            starts |= Q(label__istartswith=word)
        queryset = queryset.annotate(rank=Case(
            When(exact, then=Value(0)), When(starts, then=Value(1)), default=Value(2),
            output_field=IntegerField(),
        )).order_by('rank', 'pk')
    # Both ends and their places, in a fixed number of queries.
    return queryset.prefetch_related(*_ends_prefetch())


def _id_match(word):
    """
    A cable by its ID, written "#123" as NetBox names a cable without a label.
    A plain number is a label: "24" should not also find the cable with ID 24.
    """
    number = word[1:]
    return Q(pk=int(number)) if word.startswith('#') and number.isdigit() and len(number) < 19 else Q(pk__in=[])


def prefetch_ends(cables):
    """Loads the ends of already fetched `cables` in a fixed number of queries."""
    prefetch_related_objects(list(cables), *_ends_prefetch())


def _end_text(ends):
    """
    One end of a cable: its device (or power panel) followed by its ports,
    "sw01 Gi1/0/1, Gi1/0/2". A circuit end reads "CID: Termination A".
    """
    names = {}  # device -> its ports on this end, in order
    for end in ends:
        port = end.termination
        if port is None:
            continue
        parent = end._device or getattr(port, 'power_panel', None)
        if parent is None:
            names.setdefault(str(port), [])
        else:
            names.setdefault(str(parent), []).append(port.name)
    if not names:
        return _('(not connected)')
    return '; '.join(f'{parent} {", ".join(ports)}'.strip() for parent, ports in names.items())


def _end_place(ends):
    """Where one end of a cable is: "Site / Rack", or the site or location alone."""
    for end in ends:
        parts = [str(part) for part in (end._site, end._rack or end._location) if part is not None]
        if parts:
            return ' / '.join(parts)
    return None


def _sides(cable):
    """The cable's ends on side A and side B."""
    sides = {'A': [], 'B': []}
    for end in cable.terminations.all():
        sides.setdefault(end.cable_end, []).append(end)
    return sides


def ends(cable):
    """Both ends of a cable: "sw01 Gi1/0/1 ↔ pp-01 24"."""
    sides = _sides(cable)
    return _end_text(sides['A']) + ARROW + _end_text(sides['B'])


def name(cable):
    """
    A cable's name where cables are listed (map sidebar, popups): its label
    followed by both ends, "24 · sw01 Gi1/0/1 ↔ pp-01 24".
    """
    return f'{cable}{DOT}{ends(cable)}'


def describe(cable):
    """
    A cable as the route picker lists it: `display` is both ends, `detail`
    the cable's own name and where the ends are.
    """
    sides = _sides(cable)
    places = []
    for side in ('A', 'B'):
        place = _end_place(sides[side])
        if place and place not in places:
            places.append(place)
    return {
        'id': cable.pk,
        'display': _end_text(sides['A']) + ARROW + _end_text(sides['B']),
        'detail': DOT.join([_('Cable {name}').format(name=cable), *places]),
        'url': cable.get_absolute_url(),
    }
