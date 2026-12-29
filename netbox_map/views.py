import logging
import mimetypes
import os

from django.contrib import messages
from django.http import FileResponse, Http404, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils.http import urlencode
from django.utils.translation import gettext_lazy as _
from django.views.generic import View

from netbox.object_actions import AddObject, BulkDelete, BulkExport
from netbox.views import generic
from utilities.query import count_related
from utilities.views import ConditionalLoginRequiredMixin, ViewTab, register_model_view

from . import cards, edit_session, filtersets, forms, tables, thumbnails, viewer
from .choices import BaseLayerChoices
from .models import Map, MapMarker, MapOverlay, MapShape
from .visibility import VisibleRelationsMixin, visible_relations

logger = logging.getLogger(__name__)


#
# Maps
#

@register_model_view(Map, 'list', path='', detail=False)
class MapListView(VisibleRelationsMixin, generic.ObjectListView):
    """
    All maps, as NetBox's usual table or as a grid of cards. ?view=grid or
    ?view=list switches; each user's last choice is kept in their NetBox
    preferences.
    """
    queryset = tables.with_marker_count(Map.objects.select_related('scope_type'))
    filterset = filtersets.MapFilterSet
    filterset_form = forms.MapFilterForm
    table = tables.MapTable
    template_name = 'netbox_map/map_list.html'

    # Where the choice is kept in the user's preferences.
    VIEW_PREFERENCE = 'plugins.netbox_map.maps_view'
    # The most maps the grid shows at once; filters narrow it down.
    GRID_LIMIT = 200

    def get_extra_context(self, request):
        user = request.user
        view = request.GET.get('view')
        if view in ('grid', 'list'):
            if user.is_authenticated and user.config.get(self.VIEW_PREFERENCE) != view:
                user.config.set(self.VIEW_PREFERENCE, view, commit=True)
        else:
            view = (user.config.get(self.VIEW_PREFERENCE) if user.is_authenticated else None) or 'list'
        if view != 'grid':
            return {'view': 'list'}
        # The filters are already applied to self.queryset.
        maps = (
            self.queryset.restrict(user, 'view')
            .annotate(shape_count=count_related(MapShape, 'map'))
        )
        maps = list(maps[:self.GRID_LIMIT + 1])
        more_maps = len(maps) > self.GRID_LIMIT
        maps = maps[:self.GRID_LIMIT]
        # What map.js needs to draw each card's picture of its start view.
        thumbnail_data = thumbnails.grid_data(maps, user)
        backgrounds = thumbnail_data['backgrounds']
        return {
            'view': 'grid',
            'maps': maps,
            'more_maps': more_maps,
            'thumbnail_data': thumbnail_data,
            # Credit for the tiles in the pictures, shown once under the grid.
            # map.js swaps it for the background the user last picked.
            'thumbnail_attribution': backgrounds[0]['attribution'] if backgrounds and any(
                m.base_layer == BaseLayerChoices.WORLD for m in maps
            ) else '',
        }


@register_model_view(Map)
class MapView(VisibleRelationsMixin, generic.ObjectView):
    queryset = Map.objects.select_related('scope_type')

    def get(self, request, **kwargs):
        # "Edit map" opens ?edit=start: keep a copy of the map for Discard,
        # then go on to the editor at ?edit=1, which a reload keeps.
        if request.GET.get('edit') == 'start':
            instance = self.get_object(**kwargs)
            if request.user.is_authenticated:
                edit_session.start(request, instance)
            return redirect(instance.get_absolute_url() + '?edit=1')
        return super().get(request, **kwargs)

    def get_extra_context(self, request, instance):
        """The map and its sidebar. The lists of its parts are on the Objects tab."""
        # The map itself. ?edit=1 turns on the editor, ?marker=<id> zooms to one marker.
        highlight = request.GET.get('marker')
        data = viewer.map_data(instance, request, highlight=int(highlight) if str(highlight).isdecimal() else None)
        can_edit = any(data['can'].values())
        editing = can_edit and request.GET.get('edit') == '1'
        # Discard needs a copy from when editing started; a page opened
        # straight at ?edit=1 (bookmark, expired session) starts one now.
        if editing and not edit_session.has_copy(request, instance):
            edit_session.start(request, instance)
        return {
            'map_data': data,
            'can_edit': can_edit,
            'editing': editing,
            'edit_changed': editing and edit_session.has_changes(request, instance),
            'unplaced_markers': [marker for marker in data['markers'] if marker['x'] is None],
        }


@register_model_view(Map, 'objects')
class MapObjectsView(VisibleRelationsMixin, generic.ObjectView):
    """
    Second tab of a map: its details and everything on it (submaps, markers,
    overlays, shapes), so that the first tab holds only the map.
    """
    queryset = Map.objects.select_related('scope_type')
    template_name = 'netbox_map/map_objects.html'
    tab = ViewTab(label=_('Objects'), weight=500)
    # Rows shown in each list; the rest are a link away.
    PANEL_ROWS = 25

    def get_extra_context(self, request, instance):
        """The map's submaps and parts, each as a table with its own add button."""
        sections = (
            (_('Submaps'), Map, tables.MapTable, tables.with_marker_count(instance.children.all()), 'parent'),
            (_('Markers'), MapMarker, tables.MapMarkerTable, instance.markers.select_related('object_type'), 'map'),
            (_('Overlays'), MapOverlay, tables.MapOverlayTable, instance.overlays.all(), 'map'),
            (_('Shapes'), MapShape, tables.MapShapeTable, instance.shapes.all(), 'map'),
        )
        panels = []
        for heading, model, table_class, queryset, field in sections:
            queryset = queryset.restrict(request.user, 'view').prefetch_related(
                *visible_relations(model, request.user)
            )
            count = queryset.count()
            table = table_class(queryset[:self.PANEL_ROWS], orderable=False)
            # A column naming this map says nothing on the map's own page.
            for column in ('map', 'parent'):
                if column in table.columns.names():
                    table.columns.hide(column)
            opts = model._meta
            panels.append({
                'heading': heading,
                'table': table,
                # Shapes are drawn on the map, not added from a form.
                'add_url': None if model is MapShape else f'plugins:netbox_map:{opts.model_name}_add',
                'add_permission': f'{opts.app_label}.add_{opts.model_name}',
                'add_field': field,
                'count': count,
                'more': count > self.PANEL_ROWS,
                # The full list, filtered to this map.
                'list_url': reverse(f'plugins:netbox_map:{opts.model_name}_list') + '?' + urlencode(
                    {f'{field}_id': instance.pk}
                ),
            })
        return {'panels': panels}


@register_model_view(Map, 'edit_end', path='edit-end')
class MapEditEndView(ConditionalLoginRequiredMixin, View):
    """
    Leaves the map editor. Done keeps everything (it is saved already);
    Discard puts the map back as it was when editing started (edit_session.py).
    """

    def post(self, request, pk):
        map_ = get_object_or_404(Map.objects.restrict(request.user, 'view'), pk=pk)
        if request.POST.get('discard'):
            skipped = edit_session.discard(request, map_)
            if skipped:
                messages.warning(request, _(
                    '{count} changes could not be undone. You may not have permission, another change may '
                    'conflict, or the image may be deleted.'
                ).format(count=skipped))
            else:
                messages.success(request, _('The changes were discarded.'))
        else:
            edit_session.end(request, map_)
        return redirect(map_.get_absolute_url())


@register_model_view(Map, 'add', detail=False)
@register_model_view(Map, 'edit')
class MapEditView(VisibleRelationsMixin, generic.ObjectEditView):
    queryset = Map.objects.all()
    form = forms.MapForm


@register_model_view(Map, 'delete')
class MapDeleteView(VisibleRelationsMixin, generic.ObjectDeleteView):
    queryset = Map.objects.all()


@register_model_view(Map, 'bulk_import', path='import', detail=False)
class MapBulkImportView(generic.BulkImportView):
    queryset = Map.objects.all()
    model_form = forms.MapImportForm


@register_model_view(Map, 'bulk_edit', path='edit', detail=False)
class MapBulkEditView(VisibleRelationsMixin, generic.BulkEditView):
    queryset = tables.with_marker_count(Map.objects.all())
    filterset = filtersets.MapFilterSet
    table = tables.MapTable
    form = forms.MapBulkEditForm


@register_model_view(Map, 'bulk_delete', path='delete', detail=False)
class MapBulkDeleteView(VisibleRelationsMixin, generic.BulkDeleteView):
    queryset = tables.with_marker_count(Map.objects.all())
    filterset = filtersets.MapFilterSet
    table = tables.MapTable


#
# Parts of a map: overlays, markers and shapes. They have no page of their
# own; each links to its map. Lists, add, edit and delete only.
#

PART_ACTIONS = (AddObject, BulkExport, BulkDelete)


@register_model_view(MapOverlay, 'list', path='', detail=False)
class MapOverlayListView(generic.ObjectListView):
    queryset = MapOverlay.objects.select_related('map')
    filterset = filtersets.MapOverlayFilterSet
    filterset_form = forms.MapOverlayFilterForm
    table = tables.MapOverlayTable
    actions = PART_ACTIONS


@register_model_view(MapOverlay, 'add', detail=False)
@register_model_view(MapOverlay, 'edit')
class MapOverlayEditView(generic.ObjectEditView):
    queryset = MapOverlay.objects.all()
    form = forms.MapOverlayForm


@register_model_view(MapOverlay, 'delete')
class MapOverlayDeleteView(generic.ObjectDeleteView):
    queryset = MapOverlay.objects.all()


@register_model_view(MapOverlay, 'bulk_delete', path='delete', detail=False)
class MapOverlayBulkDeleteView(generic.BulkDeleteView):
    queryset = MapOverlay.objects.all()
    filterset = filtersets.MapOverlayFilterSet
    table = tables.MapOverlayTable


class OverlayImageView(ConditionalLoginRequiredMixin, View):
    """
    An overlay's image file, for users who may view the overlay. Pages load
    overlays from here instead of NetBox's media folder, because a file
    opened from here can't run scripts: an SVG is sandboxed by
    Content-Security-Policy, and nosniff stops the browser from treating
    any file as something else.
    """
    def get(self, request, pk):
        overlay = get_object_or_404(MapOverlay.objects.restrict(request.user, 'view'), pk=pk)
        if not overlay.image:
            raise Http404
        try:
            file = overlay.image.open('rb')
        except OSError:
            logger.warning('Overlay %s: image file %s is missing', overlay.pk, overlay.image.name)
            raise Http404
        name = os.path.basename(overlay.image.name)
        content_type = mimetypes.guess_type(name)[0] or 'application/octet-stream'
        response = FileResponse(file, content_type=content_type)
        # The address changes with the file (see MapOverlay.image_url).
        response['Cache-Control'] = 'private, max-age=31536000, immutable'
        response['X-Content-Type-Options'] = 'nosniff'
        response['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        return response


@register_model_view(MapMarker, 'list', path='', detail=False)
class MapMarkerListView(VisibleRelationsMixin, generic.ObjectListView):
    queryset = MapMarker.objects.select_related('map', 'object_type')
    filterset = filtersets.MapMarkerFilterSet
    filterset_form = forms.MapMarkerFilterForm
    table = tables.MapMarkerTable
    actions = PART_ACTIONS


@register_model_view(MapMarker, 'add', detail=False)
@register_model_view(MapMarker, 'edit')
class MapMarkerEditView(VisibleRelationsMixin, generic.ObjectEditView):
    queryset = MapMarker.objects.all()
    form = forms.MapMarkerForm


@register_model_view(MapMarker, 'delete')
class MapMarkerDeleteView(VisibleRelationsMixin, generic.ObjectDeleteView):
    queryset = MapMarker.objects.all()


@register_model_view(MapMarker, 'bulk_delete', path='delete', detail=False)
class MapMarkerBulkDeleteView(VisibleRelationsMixin, generic.BulkDeleteView):
    queryset = MapMarker.objects.all()
    filterset = filtersets.MapMarkerFilterSet
    table = tables.MapMarkerTable


# Shapes are drawn on the map, so there is no add form.
@register_model_view(MapShape, 'list', path='', detail=False)
class MapShapeListView(VisibleRelationsMixin, generic.ObjectListView):
    queryset = MapShape.objects.select_related('map')
    filterset = filtersets.MapShapeFilterSet
    filterset_form = forms.MapShapeFilterForm
    table = tables.MapShapeTable
    actions = (BulkExport, BulkDelete)


@register_model_view(MapShape, 'edit')
class MapShapeEditView(VisibleRelationsMixin, generic.ObjectEditView):
    queryset = MapShape.objects.all()
    form = forms.MapShapeForm


@register_model_view(MapShape, 'delete')
class MapShapeDeleteView(VisibleRelationsMixin, generic.ObjectDeleteView):
    queryset = MapShape.objects.all()


@register_model_view(MapShape, 'bulk_delete', path='delete', detail=False)
class MapShapeBulkDeleteView(VisibleRelationsMixin, generic.BulkDeleteView):
    queryset = MapShape.objects.all()
    filterset = filtersets.MapShapeFilterSet
    table = tables.MapShapeTable


#
# Data of one marker, as the map draws it. The editor reads it after adding
# a marker through the REST API, to draw it with its status color and icon.
#

class MarkerDataView(ConditionalLoginRequiredMixin, View):
    def get(self, request, pk):
        marker = get_object_or_404(MapMarker.objects.restrict(request.user, 'view'), pk=pk)
        data = viewer.marker_data(marker, request.user)
        if data is None:
            return JsonResponse({'detail': 'Not found.'}, status=404)
        return JsonResponse(data)


#
# The card shown when the mouse rests on a marker (see cards.py).
#

class MarkerCardView(ConditionalLoginRequiredMixin, View):
    def get(self, request, pk):
        marker = get_object_or_404(MapMarker.objects.restrict(request.user, 'view'), pk=pk)
        # Same rule as the map itself: no card for an object the user can't see.
        if viewer.marker_data(marker, request.user) is None or marker.object is None:
            raise Http404
        return render(request, 'netbox_map/inc/hover_card.html',
                      cards.card_context(marker.object, marker.object_type, request.user,
                                         viewer.describe(marker, marker.object)))


class ShapeCardView(ConditionalLoginRequiredMixin, View):
    """The card of a line drawn as a route: a cable, cable bundle, circuit or wireless link."""

    def get(self, request, pk):
        shape = get_object_or_404(MapShape.objects.restrict(request.user, 'view'), pk=pk)
        route = viewer.route_object(shape, request.user)
        if route is None:
            raise Http404
        return render(request, 'netbox_map/inc/hover_card.html',
                      cards.card_context(route, shape.object_type, request.user, viewer.describe(shape, route)))
