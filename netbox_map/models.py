"""
Maps and what is on them.

Map is a NetBoxModel: change log, tags, custom fields, journal, REST API and
Event Rules come with that. MapOverlay (an image laid over the map),
MapMarker (a NetBox object or a text label at a point) and MapShape (a line,
area or circle drawn on the map) are change-logged parts of a map, their
entries shown under the map.

Positions are plain x/y numbers. On a world map x is the longitude and y
the latitude, in degrees. On an image-only map they are pixels of the
background image, measured from its bottom-left corner (Leaflet's "simple"
coordinates).

The plugin never changes NetBox's own tables. Objects on a map are referred
to by type and ID (a generic relation), so removing the plugin leaves NetBox
as it was; see signals.py for what happens when such an object is deleted.
"""
import os
import secrets

from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.urls import reverse
from django.utils.translation import gettext_lazy as _

from dcim.constants import LOCATION_SCOPE_TYPES
from netbox.models import ChangeLoggedModel, NetBoxModel
from utilities.fields import ColorField

from . import images
from .choices import BaseLayerChoices, ShapeKindChoices, ShapeLevelChoices
from .visibility import VisibleGenericForeignKey

# Models a map can be assigned to. Its page then shows the map.
MAP_SCOPE_TYPES = LOCATION_SCOPE_TYPES  # region, site group, site, location

# What a line on a map can be the route of.
ROUTE_TYPES = (
    models.Q(app_label='dcim', model__in=('cable', 'cablebundle'))
    | models.Q(app_label='circuits', model='circuit')
    | models.Q(app_label='wireless', model='wirelesslink')
)
# The map's own parts can't be markers.
MAP_PARTS = ('mapmarker', 'mapoverlay', 'mapshape')

# What Suggest cables offers, and so what a map can hide from it.
SUGGESTION_TYPES = ('dcim.cable', 'dcim.cablebundle', 'wireless.wirelesslink')

# The sidebar's Show switches that a map can hide when it opens (CATEGORIES
# in map.js), plus "names" for the names next to markers and areas.
DEFAULT_HIDDEN_PARTS = (
    'device', 'rack', 'map', 'other', 'label', 'cable', 'wireless', 'area', 'line', 'circle', 'junction', 'image',
    'names',
)


def is_hidden_key(key):
    """A value allowed in Map.default_hidden: a part key, or a device role as role:<ID> or role:none."""
    if not isinstance(key, str):
        return False
    if key.startswith('role:'):
        role = key[len('role:'):]
        return role == 'none' or role.isdecimal()
    return key in DEFAULT_HIDDEN_PARTS


ROUTE_MODELS = (('dcim', 'cable'), ('dcim', 'cablebundle'), ('circuits', 'circuit'), ('wireless', 'wirelesslink'))


def number_pair(value):
    """Whether `value` is [a, b], two numbers (a moved label's offset or position)."""
    return isinstance(value, list) and len(value) == 2 and all(
        isinstance(v, (int, float)) and not isinstance(v, bool) for v in value
    )


def overlay_upload_to(instance, filename):
    """
    Overlay images go to MEDIA_ROOT/netbox-map/, under the map's ID. The
    name starts with a random part, so the address of the file in the media
    folder can't be guessed.
    """
    return f'netbox-map/{instance.map_id}/{secrets.token_hex(16)}-{os.path.basename(filename)}'


def marker_types():
    """Every NetBox object type a marker can point at: the public ones, minus the parts of a map."""
    from core.models import ObjectType

    return ObjectType.objects.public().exclude(app_label='netbox_map', model__in=MAP_PARTS)


class Map(NetBoxModel):
    """
    One map: a world map or a plain background, with overlays, shapes and
    markers on it. A map can sit under another map (a submap), and can be
    assigned to a region, site group, site or location.
    """
    name = models.CharField(verbose_name=_('name'), max_length=100, unique=True)
    parent = models.ForeignKey(
        to='self', verbose_name=_('parent'), on_delete=models.SET_NULL, related_name='children',
        blank=True, null=True,
        help_text=_('The map that this map belongs to. For example, a floor plan can belong to the map of a '
                    'building.'),
    )
    base_layer = models.CharField(
        verbose_name=_('base layer'), max_length=20, choices=BaseLayerChoices, default=BaseLayerChoices.WORLD,
        help_text=_('World map: overlays are shown on top of a real map. Image only: the first overlay is '
                    'the whole map.'),
    )
    scope_type = models.ForeignKey(
        to='contenttypes.ContentType', on_delete=models.PROTECT, related_name='+',
        limit_choices_to={'model__in': MAP_SCOPE_TYPES}, blank=True, null=True,
    )
    scope_id = models.PositiveBigIntegerField(blank=True, null=True)
    scope = VisibleGenericForeignKey(ct_field='scope_type', fk_field='scope_id')
    description = models.CharField(verbose_name=_('description'), max_length=200, blank=True)
    comments = models.TextField(verbose_name=_('comments'), blank=True)
    # Where the map opens. Empty: zoomed to fit everything on it.
    default_x = models.FloatField(verbose_name=_('default x'), blank=True, null=True)
    default_y = models.FloatField(verbose_name=_('default y'), blank=True, null=True)
    default_zoom = models.FloatField(verbose_name=_('default zoom'), blank=True, null=True)
    rotation = models.FloatField(
        verbose_name=_('rotation'), default=0,
        validators=(MinValueValidator(-360), MaxValueValidator(360)),
        help_text=_('How many degrees the map is turned clockwise. With 0, north is at the top. With 90, '
                    'north is on the right.'),
    )
    # How far each background layer is moved to line up with the others,
    # by layer name: {"Satellite": [east, north]} in meters.
    layer_offsets = models.JSONField(verbose_name=_('layer offsets'), default=dict, blank=True)
    # Cable suggestions the user hid, so the editor's Suggest cables never
    # lists them again, by type: {"dcim.cable": [12, 13], "dcim.cablebundle":
    # [4], "wireless.wirelesslink": [7]}. See cable_suggestions.py.
    hidden_suggestions = models.JSONField(verbose_name=_('hidden suggestions'), default=dict, blank=True)
    # What the sidebar's Show switches hide when the map opens, for everyone
    # who has not changed them on this map: part keys ("cable", "area", ...),
    # "names" for the names next to markers and areas, and "role:<id>" or
    # "role:none" for device roles. See DEFAULT_HIDDEN_PARTS.
    default_hidden = models.JSONField(verbose_name=_('hidden when opened'), default=list, blank=True)

    clone_fields = ('parent', 'base_layer', 'scope_type', 'scope_id', 'rotation')

    class Meta:
        ordering = ('name',)
        indexes = (models.Index(fields=('scope_type', 'scope_id')),)
        verbose_name = _('map')
        verbose_name_plural = _('maps')

    def __str__(self):
        return self.name

    def get_absolute_url(self):
        return reverse('plugins:netbox_map:map', args=[self.pk])

    def clean(self):
        super().clean()
        # A map can't be its own ancestor.
        ancestor = self.parent
        while ancestor is not None:
            if self.pk and ancestor.pk == self.pk:
                raise ValidationError({'parent': _('A map cannot belong to itself or to one of its submaps.')})
            ancestor = ancestor.parent
        if self.scope_type_id and self.scope_type.model not in MAP_SCOPE_TYPES:
            raise ValidationError({'scope': _('A map can be assigned to a region, site group, site or location.')})
        if bool(self.scope_type_id) != bool(self.scope_id):
            raise ValidationError({'scope': _('Select both the type and the object, or leave both blank.')})
        view = (self.default_x, self.default_y, self.default_zoom)
        if any(value is not None for value in view) and None in view:
            raise ValidationError(_('Enter both the default position and the zoom level, or leave them all '
                                    'blank.'))
        offsets = self.layer_offsets
        if offsets and not (isinstance(offsets, dict) and all(
            isinstance(name, str) and isinstance(offset, list) and len(offset) == 2
            and all(isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v) <= 1000 for v in offset)
            for name, offset in offsets.items()
        )):
            raise ValidationError({'layer_offsets': _(
                'Enter layer offsets in the format {"Satellite": [1.5, -0.5]}. The values are meters to the '
                'east and to the north, up to 1000.'
            )})
        hidden = self.hidden_suggestions
        if hidden and not (isinstance(hidden, dict) and all(
            name in SUGGESTION_TYPES and isinstance(ids, list)
            and all(isinstance(pk, int) and not isinstance(pk, bool) for pk in ids)
            for name, ids in hidden.items()
        )):
            raise ValidationError({'hidden_suggestions': _(
                'Enter hidden suggestions in the format {"dcim.cable": [12, 13]}. The numbers are object IDs '
                'of the type dcim.cable, dcim.cablebundle or wireless.wirelesslink.'
            )})

        hidden = self.default_hidden
        if hidden and not (isinstance(hidden, list) and all(is_hidden_key(key) for key in hidden)):
            raise ValidationError({'default_hidden': _(
                'Enter a list of what to hide, for example ["cable", "names", "role:3"]. Allowed values: {keys}, '
                'and role:<ID> or role:none for device roles.'
            ).format(keys=', '.join(DEFAULT_HIDDEN_PARTS))})

    @property
    def has_default_view(self):
        return None not in (self.default_x, self.default_y, self.default_zoom)


class MapOverlay(ChangeLoggedModel):
    """
    An image laid over a map, such as a floor plan over a world map, with
    its own opacity. On an image-only map the first overlay (lowest weight)
    is the background.

    The corners are left empty until the overlay is placed. An unplaced
    overlay is drawn at its own pixel size on an image-only map, and over the
    current view on a world map.
    """
    map = models.ForeignKey(to=Map, verbose_name=_('map'), on_delete=models.CASCADE, related_name='overlays')
    name = models.CharField(verbose_name=_('name'), max_length=100)
    image = models.FileField(
        verbose_name=_('image'), upload_to=overlay_upload_to, max_length=255, validators=[images.validate_image],
        help_text=_('PNG, JPEG, GIF, WebP or SVG.'),
    )
    image_width = models.PositiveIntegerField(verbose_name=_('image width'), editable=False, default=0)
    image_height = models.PositiveIntegerField(verbose_name=_('image height'), editable=False, default=0)
    opacity = models.PositiveSmallIntegerField(
        verbose_name=_('opacity'), default=100, validators=[MinValueValidator(0), MaxValueValidator(100)],
        help_text=_('The opacity in percent. With 100, the image is solid. With lower values, the map below '
                    'is visible through the image.'),
    )
    weight = models.PositiveSmallIntegerField(
        verbose_name=_('weight'), default=100,
        help_text=_('Overlays with a higher weight are shown on top.'),
    )
    # Bottom-left and top-right corners. See the module notes for units.
    x_min = models.FloatField(verbose_name=_('left'), blank=True, null=True)
    y_min = models.FloatField(verbose_name=_('bottom'), blank=True, null=True)
    x_max = models.FloatField(verbose_name=_('right'), blank=True, null=True)
    y_max = models.FloatField(verbose_name=_('top'), blank=True, null=True)

    class Meta:
        ordering = ('map', 'weight', 'name')
        constraints = (
            models.UniqueConstraint(fields=('map', 'name'), name='netbox_map_overlay_unique_name'),
        )
        verbose_name = _('overlay')
        verbose_name_plural = _('overlays')

    def __str__(self):
        return self.name

    def get_absolute_url(self):
        return self.map.get_absolute_url()

    @property
    def is_placed(self):
        return None not in (self.x_min, self.y_min, self.x_max, self.y_max)

    @property
    def image_url(self):
        """
        Where pages load the image from: the plugin's own view, which adds
        headers that stop an SVG from running scripts (see views.py). The
        file name is part of the address, so a new file gets a new address.
        """
        url = reverse('plugins:netbox_map:mapoverlay_image', args=[self.pk])
        return f'{url}?v={os.path.basename(self.image.name)}' if self.image else url

    def clean(self):
        super().clean()
        corners = (self.x_min, self.y_min, self.x_max, self.y_max)
        if any(value is not None for value in corners) and None in corners:
            raise ValidationError(_('Enter all four corners, or leave them all blank to place the overlay '
                                    'later.'))
        if self.is_placed and (self.x_min >= self.x_max or self.y_min >= self.y_max):
            raise ValidationError(_('The left value must be less than the right value, and the bottom value '
                                    'must be less than the top value.'))

    def save(self, *args, **kwargs):
        # Remember the pixel size whenever a new file comes in.
        if self.image and (images.is_new(self.image) or not self.image_width):
            try:
                self.image_width, self.image_height = images.image_size(self.image)
            except FileNotFoundError:
                # The stored file is gone: the overlay's other fields can still be saved.
                pass
        super().save(*args, **kwargs)


class MapMarker(ChangeLoggedModel):
    """
    A point on a map: a NetBox object (device, rack, site, location, another
    map, ...) or, with no object, a text label. A marker for another map
    opens that map when clicked. Each object is on a map at most once, but
    may be on any number of maps.
    """
    map = models.ForeignKey(to=Map, verbose_name=_('map'), on_delete=models.CASCADE, related_name='markers')
    object_type = models.ForeignKey(
        to='contenttypes.ContentType', on_delete=models.CASCADE, related_name='+', blank=True, null=True,
    )
    object_id = models.PositiveBigIntegerField(blank=True, null=True)
    object = VisibleGenericForeignKey(ct_field='object_type', fk_field='object_id')
    label = models.CharField(
        verbose_name=_('label'), max_length=100, blank=True,
        help_text=_('This text is shown instead of the name of the object. It is required if the marker has '
                    'no object.'),
    )
    description = models.CharField(
        verbose_name=_('description'), max_length=200, blank=True,
        help_text=_('This text is shown when you point to the marker. Leave blank to use the description of '
                    'the object.'),
    )
    icon = models.CharField(
        verbose_name=_('icon'), max_length=50, blank=True,
        help_text=_('The name of a Material Design icon without the prefix "mdi-", for example "router" or '
                    '"server".'),
    )
    color = ColorField(
        verbose_name=_('color'), blank=True,
        help_text=_('Leave blank to use the status color of the object.'),
    )
    # Empty until the marker is placed on the map.
    x = models.FloatField(verbose_name=_('x'), blank=True, null=True)
    y = models.FloatField(verbose_name=_('y'), blank=True, null=True)
    # Where the name is shown, moved from below the marker: [right, down]
    # in screen pixels. Empty: right below it.
    label_offset = models.JSONField(verbose_name=_('label offset'), blank=True, null=True)

    class Meta:
        ordering = ('map', 'label', 'pk')
        indexes = (models.Index(fields=('object_type', 'object_id')),)
        constraints = (
            models.UniqueConstraint(
                fields=('map', 'object_type', 'object_id'), name='netbox_map_marker_unique_object',
                violation_error_message=_('This object is already on the map.'),
            ),
        )
        verbose_name = _('marker')
        verbose_name_plural = _('markers')

    def __str__(self):
        if self.label:
            return self.label
        return str(self.object) if self.object is not None else _('Marker {id}').format(id=self.pk)

    def get_absolute_url(self):
        return self.map.get_absolute_url()

    @property
    def is_placed(self):
        return self.x is not None and self.y is not None

    @property
    def is_map_link(self):
        return isinstance(self.object, Map)

    def clean(self):
        super().clean()
        if bool(self.object_type_id) != bool(self.object_id):
            raise ValidationError({'object': _('Select both the type and the object, or leave both blank.')})
        if self.object_type_id:
            if not marker_types().filter(pk=self.object_type_id).exists():
                raise ValidationError({'object': _('Objects of this type cannot be placed on a map.')})
            model = self.object_type.model_class()
            if model is None or not model.objects.filter(pk=self.object_id).exists():
                raise ValidationError({'object': _('This object does not exist.')})
            if model is Map and self.object_id == self.map_id:
                raise ValidationError({'object': _('A map cannot have a link to itself.')})
        elif not self.label:
            raise ValidationError({'label': _('A marker without an object must have a label.')})
        if (self.x is None) != (self.y is None):
            raise ValidationError(_('Enter both x and y, or leave both blank to place the marker later.'))
        if self.label_offset is not None and not number_pair(self.label_offset):
            raise ValidationError({'label_offset': _('A label offset must have the format [right, down], in '
                                                     'pixels.')})


class MapShape(ChangeLoggedModel):
    """
    A line, area, circle or junction drawn on a map, such as a room outline,
    a cable route or a manhole. Lines and areas are a list of [x, y] points;
    a circle is one point (its center) and a radius, in meters on a world map
    and pixels on an image-only map. A junction is one point that lines run
    through.
    """
    map = models.ForeignKey(to=Map, verbose_name=_('map'), on_delete=models.CASCADE, related_name='shapes')
    kind = models.CharField(verbose_name=_('type'), max_length=20, choices=ShapeKindChoices)
    label = models.CharField(verbose_name=_('label'), max_length=100, blank=True)
    description = models.CharField(
        verbose_name=_('description'), max_length=200, blank=True,
        help_text=_('This text is shown when you point to the shape. Leave blank to use the description of '
                    'the cable, if the shape is a cable route.'),
    )
    color = ColorField(verbose_name=_('color'), default='2196f3')
    points = models.JSONField(verbose_name=_('points'), default=list, help_text=_('A list of points in the '
                                                                                  'format [x, y].'))
    radius = models.FloatField(verbose_name=_('radius'), blank=True, null=True)
    link = models.ForeignKey(
        to=Map, verbose_name=_('opens map'), on_delete=models.SET_NULL, related_name='+', blank=True, null=True,
        help_text=_('This map opens when you click the shape. For example, the outline of a building can '
                    'open its floor plan.'),
    )
    # A line can be the route of a cable, a cable bundle, a circuit or a wireless link.
    object_type = models.ForeignKey(
        to='contenttypes.ContentType', on_delete=models.PROTECT, related_name='+',
        limit_choices_to=ROUTE_TYPES, blank=True, null=True,
    )
    object_id = models.PositiveBigIntegerField(blank=True, null=True)
    object = VisibleGenericForeignKey(ct_field='object_type', fk_field='object_id')
    level = models.SmallIntegerField(
        verbose_name=_('level'), choices=ShapeLevelChoices, default=ShapeLevelChoices.GROUND,
        help_text=_('A line is dashed where it goes under an area or circle on a higher level.'),
    )
    # What a line's points are attached to on the map, so they follow when it
    # moves: {"start": {"marker": <id>}, "end": {"shape": <id>}, "via":
    # [{"point": <index>, "shape": <id>}]}. "via" holds points in between, such
    # as junctions the line runs through. Only on the map: nothing is
    # connected in NetBox.
    ends = models.JSONField(verbose_name=_('connected ends'), default=dict, blank=True)
    # Points a line bends smoothly through, by index (the others are sharp
    # turns). Empty: a line of straight pieces.
    smooth = models.JSONField(verbose_name=_('smooth points'), default=list, blank=True)
    # Where an area's or circle's label is shown, [x, y] on the map. Empty: its middle.
    label_position = models.JSONField(verbose_name=_('label position'), blank=True, null=True)

    class Meta:
        ordering = ('map', 'label', 'pk')
        indexes = (models.Index(fields=('object_type', 'object_id')),)
        verbose_name = _('shape')
        verbose_name_plural = _('shapes')

    def __str__(self):
        return self.label or _('{kind} {id}').format(kind=self.get_kind_display(), id=self.pk)

    def get_absolute_url(self):
        return self.map.get_absolute_url()

    def clean(self):
        super().clean()
        points = self.points
        if not isinstance(points, list) or not all(
            isinstance(point, (list, tuple)) and len(point) == 2
            and all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in point)
            for point in points
        ):
            raise ValidationError({'points': _('Points must be a list of number pairs in the format [x, y].')})
        least = {ShapeKindChoices.LINE: 2, ShapeKindChoices.AREA: 3, ShapeKindChoices.CIRCLE: 1}.get(self.kind, 1)
        if len(points) < least:
            raise ValidationError({'points': _('A {kind} needs at least {count} points.').format(
                kind=self.get_kind_display().lower(), count=least,
            )})
        if self.kind == ShapeKindChoices.JUNCTION and len(points) != 1:
            raise ValidationError({'points': _('A junction must have exactly one point.')})
        if self.kind == ShapeKindChoices.CIRCLE:
            if len(points) != 1:
                raise ValidationError({'points': _('A circle must have exactly one point, its center.')})
            if not self.radius or self.radius <= 0:
                raise ValidationError({'radius': _('The radius of a circle must be greater than zero.')})
        elif self.radius is not None:
            raise ValidationError({'radius': _('Only circles have a radius.')})
        if self.link_id and self.link_id == self.map_id:
            raise ValidationError({'link': _('A shape cannot open the map that it is on.')})
        if bool(self.object_type_id) != bool(self.object_id):
            raise ValidationError({'object': _('Select both the type and the object, or leave both blank.')})
        if self.object_type_id:
            if self.kind != ShapeKindChoices.LINE:
                raise ValidationError({'object': _('Only a line can be a route.')})
            if (self.object_type.app_label, self.object_type.model) not in ROUTE_MODELS:
                raise ValidationError({'object': _(
                    'Select a cable, cable bundle, circuit or wireless link for the route.'
                )})
        if self.label_position is not None and not number_pair(self.label_position):
            raise ValidationError({'label_position': _('A label position must have the format [x, y].')})
        if self.smooth:
            if self.kind != ShapeKindChoices.LINE:
                raise ValidationError({'smooth': _('Only a line can be curved.')})
            if not isinstance(self.smooth, list) or not all(
                isinstance(index, int) and not isinstance(index, bool) and 0 < index < len(points) - 1
                for index in self.smooth
            ):
                raise ValidationError({'smooth': _('Smooth points must be a list of point numbers between the '
                                                   'first and the last point, for example [1, 2].')})
        if self.ends:
            if not self._valid_ends(len(points)):
                raise ValidationError({'ends': _(
                    'Enter ends in the format '
                    '{"start": {"marker": 1}, "end": {"shape": 2}, "via": [{"point": 1, "shape": 3}]}.'
                )})
            if self.kind != ShapeKindChoices.LINE:
                raise ValidationError({'ends': _('Only a line can have ends.')})

    def _valid_ends(self, count):
        """Whether `ends` has the shape described on the field, for a line of `count` points."""
        def target(value, extra=()):
            keys = set(value) - set(extra) if isinstance(value, dict) else None
            return (
                keys is not None and len(keys) == 1 and next(iter(keys)) in ('marker', 'shape')
                and isinstance(value[next(iter(keys))], int)
            )

        if not isinstance(self.ends, dict):
            return False
        for name, value in self.ends.items():
            if name in ('start', 'end'):
                if not target(value):
                    return False
            elif name == 'via':
                if not isinstance(value, list) or not all(
                    target(item, extra=('point',)) and isinstance(item.get('point'), int)
                    and 0 < item['point'] < count - 1
                    for item in value
                ):
                    return False
            else:
                return False
        return True
