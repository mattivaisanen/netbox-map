import django_tables2 as tables
from django.utils.translation import gettext_lazy as _

from netbox.tables import NetBoxTable, columns
from utilities.query import count_related

from .models import Map, MapMarker, MapOverlay, MapShape


def with_marker_count(queryset):
    """Adds what the maps table's Markers column shows."""
    return queryset.annotate(marker_count=count_related(MapMarker, 'map'))


PLACED = '{% load helpers %}{% checkmark record.is_placed %}'


class MapTable(NetBoxTable):
    name = tables.Column(linkify=True, verbose_name=_('Name'))
    parent = tables.Column(linkify=True, verbose_name=_('Parent'))
    base_layer = columns.ChoiceFieldColumn(verbose_name=_('Base layer'))
    scope_type = columns.ContentTypeColumn(verbose_name=_('Assigned to (type)'))
    scope = tables.Column(linkify=True, orderable=False, verbose_name=_('Assigned to'))
    # Named like the relation, so users' saved columns keep working; the
    # count itself is annotated by with_marker_count().
    markers = columns.LinkedCountColumn(
        accessor='marker_count', viewname='plugins:netbox_map:mapmarker_list',
        url_params={'map_id': 'pk'}, verbose_name=_('Markers'),
    )
    tags = columns.TagColumn(url_name='plugins:netbox_map:map_list')

    class Meta(NetBoxTable.Meta):
        model = Map
        empty_text = _('No maps found. A map shows sites, racks and devices on a world map or on your own floor plan.')
        fields = (
            'pk', 'id', 'name', 'parent', 'base_layer', 'scope_type', 'scope', 'markers', 'description', 'comments',
            'tags', 'created', 'last_updated',
        )
        default_columns = ('pk', 'name', 'parent', 'base_layer', 'scope', 'markers', 'description')


class MapOverlayTable(NetBoxTable):
    name = tables.Column(linkify=True, verbose_name=_('Name'))
    map = tables.Column(linkify=True, verbose_name=_('Map'))
    image = tables.TemplateColumn(
        template_code='<a href="{{ record.image_url }}">{{ record.image.name }}</a>', orderable=False,
        verbose_name=_('File'),
    )
    size = tables.TemplateColumn(
        template_code='{{ record.image_width }}×{{ record.image_height }}', orderable=False, verbose_name=_('Size'),
    )
    placed = tables.TemplateColumn(template_code=PLACED, orderable=False, verbose_name=_('Placed'))
    actions = columns.ActionsColumn(actions=('edit', 'delete'))

    class Meta(NetBoxTable.Meta):
        model = MapOverlay
        fields = ('pk', 'id', 'name', 'map', 'image', 'size', 'opacity', 'weight', 'placed', 'created',
                  'last_updated')
        default_columns = ('pk', 'name', 'map', 'size', 'opacity', 'weight', 'placed')


class MapMarkerTable(NetBoxTable):
    marker = tables.Column(accessor='pk', linkify=False, orderable=False, verbose_name=_('Marker'))
    map = tables.Column(linkify=True, verbose_name=_('Map'))
    object_type = columns.ContentTypeColumn(verbose_name=_('Type'))
    object = tables.Column(linkify=True, orderable=False, verbose_name=_('Object'))
    color = columns.ColorColumn(verbose_name=_('Color'))
    placed = tables.TemplateColumn(template_code=PLACED, orderable=False, verbose_name=_('Placed'))
    actions = columns.ActionsColumn(actions=('edit', 'delete'))

    class Meta(NetBoxTable.Meta):
        model = MapMarker
        fields = ('pk', 'id', 'marker', 'map', 'object_type', 'object', 'label', 'description', 'icon', 'color',
                  'x', 'y', 'placed', 'created', 'last_updated')
        default_columns = ('pk', 'marker', 'map', 'object_type', 'object', 'placed')

    def render_marker(self, record):
        return str(record)


class MapShapeTable(NetBoxTable):
    shape = tables.Column(accessor='pk', linkify=False, orderable=False, verbose_name=_('Shape'))
    map = tables.Column(linkify=True, verbose_name=_('Map'))
    kind = columns.ChoiceFieldColumn(verbose_name=_('Kind'))
    color = columns.ColorColumn(verbose_name=_('Color'))
    link = tables.Column(linkify=True, verbose_name=_('Opens map'))
    actions = columns.ActionsColumn(actions=('edit', 'delete'))

    class Meta(NetBoxTable.Meta):
        model = MapShape
        fields = ('pk', 'id', 'shape', 'map', 'kind', 'label', 'description', 'color', 'link', 'radius', 'created',
                  'last_updated')
        default_columns = ('pk', 'shape', 'map', 'kind', 'color', 'link')

    def render_shape(self, record):
        return str(record)
