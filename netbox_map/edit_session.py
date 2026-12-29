"""
Discard for the map editor.

The editor saves every change straight away, so there is nothing unsaved
to throw away. Instead, entering edit mode keeps a copy of the map's
markers, shapes and overlays (and the map's own editor settings) in the
user's NetBox session. Discard puts back that copy.

Only what this user changed since entering edit mode is put back, found in
NetBox's change log: edits that other users made to the same map at the
same time stay. Everything goes through normal saves and deletes, so the
discard itself shows in the change log too.

Nothing new is stored in the database: the copy lives in the session and
is dropped on Done or Discard.
"""
from django.contrib.contenttypes.models import ContentType
from django.core import serializers
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from core.models import ObjectChange
from netbox.context import events_queue
from utilities.exceptions import PermissionsViolation

from .models import Map, MapMarker, MapOverlay, MapShape

# The map's own fields that the editor changes; its name, parent and other
# fields are edited in NetBox's form and are left alone.
MAP_FIELDS = ('default_x', 'default_y', 'default_zoom', 'rotation', 'layer_offsets', 'hidden_suggestions',
              'default_hidden')

# Put back in this order: a marker that moves back drags the lines attached
# to it along, and the lines' own copies then win.
PARTS = (('overlays', MapOverlay), ('markers', MapMarker), ('shapes', MapShape))


def _key(map_):
    return f'netbox_map:edit:{map_.pk}'


def start(request, map_):
    """Keeps a copy of the map as it is now, replacing any older copy."""
    copy = {
        'started': timezone.now().isoformat(),
        'map': {field: getattr(map_, field) for field in MAP_FIELDS},
    }
    for name, model in PARTS:
        copy[name] = serializers.serialize('json', model.objects.filter(map=map_))
    request.session[_key(map_)] = copy


def has_copy(request, map_):
    return _key(map_) in request.session


def end(request, map_):
    """Drops the copy (Done)."""
    request.session.pop(_key(map_), None)


def _changed_ids(user, model, ids, since):
    """IDs out of `ids` that `user` created, changed or deleted after `since`."""
    if not ids:
        return set()
    return set(ObjectChange.objects.filter(
        user=user, time__gte=since,
        changed_object_type=ContentType.objects.get_for_model(model), changed_object_id__in=ids,
    ).values_list('changed_object_id', flat=True))


def has_changes(request, map_):
    """True when this user changed anything on the map since entering edit mode."""
    copy = request.session.get(_key(map_))
    if not copy:
        return False
    since = parse_datetime(copy['started'])
    if _changed_ids(request.user, Map, [map_.pk], since):
        return True
    for name, model in PARTS:
        ids = {obj.object.pk for obj in serializers.deserialize('json', copy[name])}
        ids |= set(model.objects.filter(map=map_).values_list('pk', flat=True))
        if _changed_ids(request.user, model, ids, since):
            return True
    return False


def _restore_overlay_file(saved, current):
    """
    An overlay's image file is deleted when the overlay is deleted or gets a
    new image, so an older file may be gone. Returns False when the saved
    overlay can't be put back for that reason; an existing overlay then
    keeps its current image.
    """
    if not saved.image or saved.image.storage.exists(saved.image.name):
        return True
    if current is not None:
        saved.image = current.image
        return True
    return False


def _put_back(part, user, action):
    """
    Saves one part again, on its own: False when it can't be, and the rest
    goes on. It can clash with what others did meanwhile (the same object
    placed again, the same overlay name), and `user` needs permission for
    `action` on the part as it is after saving.
    """
    events = dict(events_queue.get())
    try:
        with transaction.atomic():
            part.validate_constraints()
            part.save()
            if not type(part).objects.restrict(user, action).filter(pk=part.pk).exists():
                raise PermissionsViolation()
    except (ValidationError, IntegrityError, PermissionsViolation):
        # Nothing was saved, so no webhooks or event rules for it either.
        events_queue.set(events)
        return False
    return True


@transaction.atomic
def discard(request, map_):
    """
    Puts the map back as it was when edit mode was entered. Returns the
    number of parts that couldn't be put back (no permission, a clash with
    someone else's change, or an overlay whose image file is already gone).
    """
    copy = request.session.pop(_key(map_), None)
    if not copy:
        return 0
    user = request.user
    since = parse_datetime(copy['started'])
    skipped = 0

    # The map's editor settings.
    if _changed_ids(user, Map, [map_.pk], since):
        if user.has_perm('netbox_map.change_map', map_):
            map_.snapshot()
            for field, value in copy['map'].items():
                setattr(map_, field, value)
            map_.save()
        else:
            skipped += 1

    # Delete what was added first, then put back the rest.
    saved_parts = {
        name: {obj.object.pk: obj.object for obj in serializers.deserialize('json', copy[name])}
        for name, model in PARTS
    }
    current_parts = {name: {obj.pk: obj for obj in model.objects.filter(map=map_)} for name, model in PARTS}
    changed = {
        name: _changed_ids(user, model, set(saved_parts[name]) | set(current_parts[name]), since)
        for name, model in PARTS
    }

    for name, model in reversed(PARTS):
        perm = f'netbox_map.delete_{model._meta.model_name}'
        for pk, obj in current_parts[name].items():
            if pk in saved_parts[name] or pk not in changed[name]:
                continue
            if user.has_perm(perm, obj):
                obj.delete()
            else:
                skipped += 1

    for name, model in PARTS:
        opts = model._meta
        for pk, saved in saved_parts[name].items():
            if pk not in changed[name]:
                continue
            current = current_parts[name].get(pk)
            if model is MapOverlay and not _restore_overlay_file(saved, current):
                skipped += 1
                continue
            if current is None:
                # Deleted while editing: added again with its old ID.
                if not user.has_perm(f'netbox_map.add_{opts.model_name}') or not _put_back(saved, user, 'add'):
                    skipped += 1
                continue
            if not user.has_perm(f'netbox_map.change_{opts.model_name}', current):
                skipped += 1
                continue
            # A marker put back above may have moved this line: start from the database.
            current.refresh_from_db()
            current.snapshot()
            for field in opts.concrete_fields:
                if not field.primary_key and field.name != 'created':
                    setattr(current, field.attname, getattr(saved, field.attname))
            if not _put_back(current, user, 'change'):
                skipped += 1
    return skipped
