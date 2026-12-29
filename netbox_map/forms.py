from django import forms
from django.contrib.contenttypes.models import ContentType
from django.urls import reverse
from django.utils.translation import gettext_lazy as _

from dcim.forms.mixins import ScopedImportForm
from dcim.models import Cable
from netbox.forms import NetBoxModelBulkEditForm, NetBoxModelFilterSetForm, NetBoxModelForm, NetBoxModelImportForm
from utilities.forms import add_blank_choice
from utilities.forms.fields import (
    ColorField,
    CommentField,
    CSVChoiceField,
    CSVModelChoiceField,
    DynamicModelChoiceField,
    DynamicModelMultipleChoiceField,
    GenericObjectChoiceField,
    TagFilterField,
)
from utilities.forms.mixins import GenericObjectFormMixin
from utilities.forms.rendering import FieldSet
from wireless.models import WirelessLink

from . import cable_search, images, wireless_search
from .choices import BaseLayerChoices, ShapeKindChoices
from .models import (
    DEFAULT_HIDDEN_PARTS,
    MAP_SCOPE_TYPES,
    ROUTE_TYPES,
    Map,
    MapMarker,
    MapOverlay,
    MapShape,
    marker_types,
)


def scope_types():
    return ContentType.objects.filter(app_label='dcim', model__in=MAP_SCOPE_TYPES)


class HiddenObjectMixin(GenericObjectFormMixin):
    """
    A form with a generic object field. When the object set now is one the
    user may not view (see visibility.py), the field is left out: it would
    show empty, and saving would then clear it.
    """
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._hidden_objects = [
            name for name, field in self._generic_object_fields()
            if getattr(self.instance, f'{name}_id') and getattr(self.instance, name) is None
        ]
        for name in self._hidden_objects:
            del self.fields[name]
            self.fieldsets = tuple(fieldset for fieldset in self.fieldsets if name not in fieldset.items)

    def save(self, *args, **kwargs):
        instance = super().save(*args, **kwargs)
        # Validation loaded the object: empty it again, so its name isn't in the "Modified ..." message.
        for name in self._hidden_objects:
            instance._meta.get_field(name).set_cached_value(instance, None)
        return instance


#
# Maps
#

# The Show switches on the map page that the map form can preset (map.js CATEGORIES).
HIDDEN_PART_CHOICES = (
    ('device', _('Devices')),
    ('rack', _('Racks')),
    ('map', _('Map links')),
    ('other', _('Other objects')),
    ('label', _('Labels')),
    ('names', _('Names')),
    ('cable', _('Cables')),
    ('wireless', _('Wireless links')),
    ('area', _('Areas')),
    ('line', _('Lines')),
    ('circle', _('Circles')),
    ('junction', _('Junctions')),
    ('image', _('Images')),
)


class RotationMixin:
    """Rotation may be left empty (or out of a CSV file): it then means north up."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if 'rotation' in self.fields:
            self.fields['rotation'].required = False

    def clean_rotation(self):
        return self.cleaned_data.get('rotation') or 0


class MapForm(RotationMixin, HiddenObjectMixin, NetBoxModelForm):
    parent = DynamicModelChoiceField(queryset=Map.objects.all(), required=False, label=_('Parent'))
    scope = GenericObjectChoiceField(
        label=_('Assigned to'), content_type_queryset=scope_types(), required=False, selector=True,
        hx_target_id='scope',
        help_text=_('The map is shown on the page of this region, site or location.'),
    )
    hidden_parts = forms.MultipleChoiceField(
        label=_('Hidden when opened'), required=False, choices=HIDDEN_PART_CHOICES,
        help_text=_('These are hidden when the map opens, until a person changes the switches under Show on the '
                    'map page. To hide device roles too, edit the map and use Save as Default in the side panel.'),
    )
    comments = CommentField()

    fieldsets = (
        FieldSet('name', 'parent', 'base_layer', 'rotation', 'description', 'tags', name=_('Map')),
        FieldSet('scope', name=_('Assignment'), html_id='scope'),
        FieldSet('hidden_parts', name=_('Default View')),
    )

    class Meta:
        model = Map
        fields = ('name', 'parent', 'base_layer', 'rotation', 'description', 'comments', 'tags')

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.initial.setdefault('hidden_parts', [
            key for key in (self.instance.default_hidden or []) if key in DEFAULT_HIDDEN_PARTS
        ])

    def clean(self):
        super().clean()
        # Device roles are not in this form: keep the ones saved on the map page.
        roles = [key for key in (self.instance.default_hidden or []) if key.startswith('role:')]
        self.instance.default_hidden = list(self.cleaned_data.get('hidden_parts') or []) + roles
        return self.cleaned_data


class MapImportForm(RotationMixin, ScopedImportForm, NetBoxModelImportForm):
    parent = CSVModelChoiceField(
        queryset=Map.objects.all(), to_field_name='name', required=False, label=_('Parent'),
        help_text=_('Name of the parent map'),
    )
    base_layer = CSVChoiceField(choices=BaseLayerChoices, required=False, label=_('Base layer'))

    class Meta:
        model = Map
        fields = (
            'name', 'parent', 'base_layer', 'rotation', 'scope_type', 'scope_id', 'description', 'comments', 'tags',
        )


class MapBulkEditForm(NetBoxModelBulkEditForm):
    parent = DynamicModelChoiceField(queryset=Map.objects.all(), required=False, label=_('Parent'))
    base_layer = forms.ChoiceField(choices=add_blank_choice(BaseLayerChoices), required=False, label=_('Base layer'))
    description = forms.CharField(max_length=200, required=False, label=_('Description'))
    comments = CommentField()

    model = Map
    fieldsets = (FieldSet('parent', 'base_layer', 'description'),)
    nullable_fields = ('parent', 'description', 'comments')


class MapFilterForm(NetBoxModelFilterSetForm):
    model = Map
    parent_id = DynamicModelMultipleChoiceField(queryset=Map.objects.all(), required=False, label=_('Parent'))
    base_layer = forms.MultipleChoiceField(choices=BaseLayerChoices, required=False, label=_('Base layer'))
    tag = TagFilterField(model)

    fieldsets = (
        FieldSet('q', 'filter_id', 'tag'),
        FieldSet('parent_id', 'base_layer', name=_('Map')),
    )


#
# Parts of a map. The add pages take ?map=<id> to start on that map.
#

class MapOverlayForm(forms.ModelForm):
    map = DynamicModelChoiceField(queryset=Map.objects.all(), label=_('Map'))

    fieldsets = (
        FieldSet('map', 'name', 'image', 'opacity', 'weight', name=_('Overlay')),
        FieldSet('x_min', 'y_min', 'x_max', 'y_max', name=_('Corners (leave blank to place the overlay on the '
                                                            'map later)')),
    )

    class Meta:
        model = MapOverlay
        fields = ('map', 'name', 'image', 'opacity', 'weight', 'x_min', 'y_min', 'x_max', 'y_max')
        widgets = {'image': forms.ClearableFileInput(attrs={'accept': images.ACCEPT})}


class ResetLabelMixin(forms.Form):
    """
    A "Reset label position" switch, shown only when the label was dragged
    away from its default place on the map. `label_field` names the model
    field that holds the moved place.
    """
    label_field = None

    reset_label = forms.BooleanField(
        label=_('Reset label position'), required=False,
        help_text=_('Put the label back in its default position on the map.'),
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if getattr(self.instance, self.label_field, None) is None:
            del self.fields['reset_label']

    def clean(self):
        super().clean()
        if self.cleaned_data.get('reset_label'):
            setattr(self.instance, self.label_field, None)
        return self.cleaned_data


class MapMarkerForm(ResetLabelMixin, HiddenObjectMixin, forms.ModelForm):
    map = DynamicModelChoiceField(queryset=Map.objects.all(), label=_('Map'))
    object = GenericObjectChoiceField(
        label=_('Object'), content_type_queryset=marker_types(), required=False, selector=True,
        hx_target_id='marker-object',
        help_text=_('For example, a device, rack, site or another map. Leave blank for a text label.'),
    )
    color = ColorField(required=False, label=_('Color'))

    fieldsets = (
        FieldSet('map', name=_('Map')),
        FieldSet('object', name=_('Object'), html_id='marker-object'),
        FieldSet('label', 'description', 'icon', 'color', 'reset_label', name=_('Appearance')),
        FieldSet('x', 'y', name=_('Position (leave blank to place the marker on the map later)')),
    )

    label_field = 'label_offset'

    class Meta:
        model = MapMarker
        fields = ('map', 'label', 'description', 'icon', 'color', 'x', 'y')


class RouteChoiceField(GenericObjectChoiceField):
    """
    The "Route of" field. Cables and wireless links are listed by both ends
    (cable_search.py, wireless_search.py) instead of by label or SSID alone;
    bundles and circuits as NetBox lists them.
    """
    # Model -> (the plugin's search for it, the module naming its objects).
    SEARCHES = {
        Cable: ('plugins-api:netbox_map-api:cable_search', cable_search),
        WirelessLink: ('plugins-api:netbox_map-api:wireless_search', wireless_search),
    }

    def prepare(self, form, field_name):
        super().prepare(form, field_name)
        if self.selected_model not in self.SEARCHES:
            return
        viewname, module = self.SEARCHES[self.selected_model]
        # Search the plugin's own search, and show its `detail` (label and
        # places) under each result, where NetBox shows a description.
        widget = self.object_field.widget
        widget.attrs['data-url'] = reverse(viewname)
        widget.attrs['ts-description-field'] = 'detail'

        # The chosen object, shown before any search, is named the same way.
        def label(obj):
            module.prefetch_ends([obj])
            return module.name(obj)
        self.object_field.label_from_instance = label
        self.object_field.widget.choices = self.object_field.choices


class MapShapeForm(ResetLabelMixin, HiddenObjectMixin, forms.ModelForm):
    """
    A shape's label, color and link. Shapes are drawn and reshaped on the map
    itself, so the form has no points; the radius shows for circles only.
    """
    color = ColorField(label=_('Color'))
    link = DynamicModelChoiceField(queryset=Map.objects.all(), required=False, label=_('Opens map'))
    object = RouteChoiceField(
        label=_('Route for'), content_type_queryset=ContentType.objects.filter(ROUTE_TYPES), required=False,
        selector=True, hx_target_id='shape-object',
        help_text=_('This line shows the route of the selected cable, cable bundle, circuit or wireless link.'),
    )

    curved = forms.BooleanField(
        label=_('Curved'), required=False,
        help_text=_('Draw a smooth curve through all points instead of straight lines.'),
    )

    fieldsets = (
        FieldSet('label', 'description', 'color', 'level', 'curved', 'link', 'radius', 'reset_label', name=_('Shape')),
        FieldSet('object', name=_('Route'), html_id='shape-object'),
    )

    label_field = 'label_position'

    class Meta:
        model = MapShape
        fields = ('label', 'description', 'color', 'level', 'link', 'radius')
        help_texts = {
            'radius': _('In meters on a world map, and in pixels on an image-only map.'),
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if self.instance.kind != ShapeKindChoices.CIRCLE:
            del self.fields['radius']
        if self.instance.kind == ShapeKindChoices.LINE:
            # Lines (cables) lead somewhere themselves: they don't open maps.
            del self.fields['link']
            self.fields['curved'].initial = bool(self.instance.smooth)
        else:
            del self.fields['curved']
            # Only lines are routes: no route field, and no empty Route section.
            self.fields.pop('object', None)
            self.fieldsets = self.fieldsets[:1]

    def clean(self):
        super().clean()
        # Curved: every point in between bends smoothly; not curved: none do.
        if 'curved' in self.fields:
            count = len(self.instance.points or [])
            self.instance.smooth = list(range(1, count - 1)) if self.cleaned_data.get('curved') else []
        return self.cleaned_data


class MapPartFilterForm(NetBoxModelFilterSetForm):
    """Shared filters of the overlay, marker and shape lists."""
    map_id = DynamicModelMultipleChoiceField(queryset=Map.objects.all(), required=False, label=_('Map'))

    fieldsets = (FieldSet('q', 'map_id'),)


class MapOverlayFilterForm(MapPartFilterForm):
    model = MapOverlay


class MapMarkerFilterForm(MapPartFilterForm):
    model = MapMarker


class MapShapeFilterForm(MapPartFilterForm):
    model = MapShape
    kind = forms.MultipleChoiceField(choices=ShapeKindChoices, required=False, label=_('Type'))

    fieldsets = (FieldSet('q', 'map_id', 'kind'),)
