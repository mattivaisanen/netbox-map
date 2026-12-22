"""
Keeps the names of objects a user may not view out of pages, lists,
exports and API answers.

Markers, routes and map assignments point at any NetBox object through a
generic relation, and maps point at each other. visible_relations() loads
those relations limited to what the user may view: an object they may not
view reads as empty, so everything that shows a map, marker or shape leaves
it out. Its type and ID stay on the row, so saving changes nothing.
"""
from collections import defaultdict

from utilities.fields import RestrictedGenericForeignKey
from utilities.querysets import RestrictedPrefetch


class VisibleGenericForeignKey(RestrictedGenericForeignKey):
    """
    NetBox's generic relation that can be loaded for one user. Objects of a
    model without object permissions (no restrict()) read as empty then.
    """
    def get_prefetch_querysets(self, instances, querysets=None):
        # A dict means RestrictedPrefetch asked: it holds the user and action.
        if isinstance(querysets, dict):
            instances = [instance for instance in instances if self._has_permissions(instance)]
        return super().get_prefetch_querysets(instances, querysets)

    def _has_permissions(self, instance):
        content_type = getattr(instance, self.ct_field)
        model = content_type.model_class() if content_type else None
        return hasattr(getattr(model, 'objects', None), 'restrict')


def visible_relations(model, user):
    """The prefetches that load `model`'s relations limited to what `user` may view."""
    from .models import Map, MapMarker, MapShape

    generic, maps = {Map: ('scope', 'parent'), MapMarker: ('object', None), MapShape: ('object', 'link')}.get(
        model, (None, None)
    )
    prefetches = []
    if generic:
        prefetches.append(RestrictedPrefetch(generic, user))
    if maps:
        prefetches.append(RestrictedPrefetch(maps, user, queryset=Map.objects.all()))
    return prefetches


class VisibleRelationsMixin:
    """For NetBox's generic views: loads relations limited to the user (see above)."""

    def get_queryset(self, request):
        queryset = super().get_queryset(request)
        return queryset.prefetch_related(*visible_relations(queryset.model, request.user))


class VisibleRelationsAPIMixin:
    """The same for REST API views."""

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        # Set here, before NetBox adds its own prefetches: the first one for a relation counts.
        self.queryset = self.queryset.prefetch_related(*visible_relations(self.queryset.model, request.user))


def visible_objects(objects, user):
    """
    The objects among `objects` the user may see, as a set of (model, pk).
    One query per kind of object, however many there are.
    """
    by_model = defaultdict(set)
    for obj in objects:
        if obj is not None:
            by_model[type(obj)].add(obj.pk)
    visible = set()
    for model, pks in by_model.items():
        # Without restrict() there are no permissions to check: not shown.
        if hasattr(model.objects, 'restrict'):
            pks = model.objects.restrict(user, 'view').filter(pk__in=pks).order_by().values_list('pk', flat=True)
            visible.update((model, pk) for pk in pks)
    return visible


def sees(obj, user, visible=None):
    """Whether the user may see `obj`; `visible` is from visible_objects(), or None to ask now."""
    if obj is None:
        return False
    if visible is None:
        visible = visible_objects([obj], user)
    return (type(obj), obj.pk) in visible
