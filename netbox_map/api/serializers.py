from rest_framework import serializers
from rest_framework.utils import html

from core.models import ObjectType
from netbox.api.fields import ChoiceField, ContentTypeField
from netbox.api.gfk_fields import GFKSerializerField
from netbox.api.serializers import ChangeLogMessageSerializer, NetBoxModelSerializer, ValidatedModelSerializer

from ..choices import BaseLayerChoices, ShapeKindChoices, ShapeLevelChoices
from ..models import MAP_SCOPE_TYPES, ROUTE_TYPES, Map, MapMarker, MapOverlay, MapShape, marker_types
from ..visibility import sees


class VisibleObjectMixin:
    """
    Refuses to point `gfk_field` at an object the user may not view, with
    the same answer NetBox gives for an ID that doesn't exist. An object
    that is already set may stay.
    """
    gfk_field = 'object'

    def validate(self, data):
        # As part of another object, `data` is an existing map (older 4.7 releases call validate() then too).
        if self.nested:
            return super().validate(data)
        type_field, id_field = f'{self.gfk_field}_type', f'{self.gfk_field}_id'
        old = (getattr(self.instance, f'{type_field}_id', None), getattr(self.instance, id_field, None))
        content_type = data.get(type_field, getattr(self.instance, type_field, None))
        pk = data.get(id_field, old[1])
        request = self.context.get('request')
        if request and content_type and pk and (content_type.pk, pk) != old:
            obj = content_type.model_class().objects.filter(pk=pk).first()
            if not sees(obj, request.user):
                raise serializers.ValidationError(
                    {id_field: [f'No object was found for this value: {pk}.']}
                )
        return super().validate(data)


class MapSerializer(VisibleObjectMixin, NetBoxModelSerializer):
    gfk_field = 'scope'
    parent = serializers.PrimaryKeyRelatedField(queryset=Map.objects.all(), required=False, allow_null=True)
    base_layer = ChoiceField(choices=BaseLayerChoices, required=False)
    scope_type = ContentTypeField(
        queryset=ObjectType.objects.filter(app_label='dcim', model__in=MAP_SCOPE_TYPES),
        required=False, allow_null=True, default=None,
    )
    scope_id = serializers.IntegerField(required=False, allow_null=True, default=None)
    scope = GFKSerializerField(read_only=True)

    class Meta:
        model = Map
        fields = (
            'id', 'url', 'display_url', 'display', 'name', 'parent', 'base_layer', 'scope_type', 'scope_id', 'scope',
            'default_x', 'default_y', 'default_zoom', 'rotation', 'layer_offsets', 'hidden_suggestions',
            'default_hidden', 'description', 'comments', 'tags',
            'custom_fields', 'created',
            'last_updated',
        )
        brief_fields = ('id', 'url', 'display', 'name', 'description')


class FormMapSerializer(MapSerializer):
    """The map of an upload: `map=<id>`, or `map.id=<id>` as NetBox's own upload forms want it."""

    def get_value(self, dictionary):
        if html.is_html_input(dictionary) and dictionary.get(self.field_name):
            return dictionary[self.field_name]
        return super().get_value(dictionary)


class MapOverlaySerializer(ChangeLogMessageSerializer, ValidatedModelSerializer):
    """An image on a map. Upload the image as multipart/form-data."""
    map = FormMapSerializer(nested=True)
    # Where pages load the image from; checks the user's permission to view the overlay.
    image_url = serializers.SerializerMethodField()
    image_width = serializers.IntegerField(read_only=True)
    image_height = serializers.IntegerField(read_only=True)

    class Meta:
        model = MapOverlay
        fields = (
            'id', 'url', 'display', 'map', 'name', 'image', 'image_url', 'image_width', 'image_height', 'opacity',
            'weight', 'x_min', 'y_min', 'x_max', 'y_max', 'created', 'last_updated',
        )
        brief_fields = ('id', 'url', 'display', 'map', 'name')

    def get_image_url(self, obj) -> str:
        url, request = obj.image_url, self.context.get('request')
        return request.build_absolute_uri(url) if request else url


class MapMarkerSerializer(VisibleObjectMixin, ChangeLogMessageSerializer, ValidatedModelSerializer):
    """A NetBox object or a text label at a point on a map."""
    map = MapSerializer(nested=True)
    # The same object types the marker form offers.
    object_type = ContentTypeField(queryset=marker_types(), required=False, allow_null=True, default=None)
    object_id = serializers.IntegerField(required=False, allow_null=True, default=None)
    object = GFKSerializerField(read_only=True)

    class Meta:
        model = MapMarker
        fields = (
            'id', 'url', 'display', 'map', 'object_type', 'object_id', 'object', 'label', 'description', 'icon',
            'color', 'x', 'y', 'label_offset', 'created', 'last_updated',
        )
        brief_fields = ('id', 'url', 'display', 'map', 'object_type', 'object_id')


class MapShapeSerializer(VisibleObjectMixin, ChangeLogMessageSerializer, ValidatedModelSerializer):
    """A line, area or circle drawn on a map."""
    map = MapSerializer(nested=True)
    kind = ChoiceField(choices=ShapeKindChoices)
    level = ChoiceField(choices=ShapeLevelChoices, required=False)
    link = serializers.PrimaryKeyRelatedField(queryset=Map.objects.all(), required=False, allow_null=True)
    # The cable, cable bundle, circuit or wireless link a line is the route of.
    object_type = ContentTypeField(queryset=ObjectType.objects.filter(ROUTE_TYPES), required=False, allow_null=True,
                                   default=None)
    object_id = serializers.IntegerField(required=False, allow_null=True, default=None)
    object = GFKSerializerField(read_only=True)

    class Meta:
        model = MapShape
        fields = ('id', 'url', 'display', 'map', 'kind', 'label', 'description', 'color', 'points', 'radius', 'link',
                  'object_type', 'object_id', 'object', 'level', 'ends', 'smooth', 'label_position', 'created',
                  'last_updated')
        brief_fields = ('id', 'url', 'display', 'map', 'kind', 'label')
