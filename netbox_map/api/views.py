"""REST API: /api/plugins/map/."""
from django.core.exceptions import ValidationError as DjangoValidationError
from django.shortcuts import get_object_or_404
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from dcim.models import Cable, Device
from netbox.api.authentication import IsAuthenticatedOrLoginNotRequired, TokenPermissions
from netbox.api.viewsets import NetBoxModelViewSet
from users.models import Token
from wireless.models import WirelessLink

from .. import cable_search, cable_suggestions, filtersets, locations, wireless_search
from ..models import Map, MapMarker, MapOverlay, MapShape
from ..visibility import VisibleRelationsAPIMixin
from . import serializers


class MapViewSet(VisibleRelationsAPIMixin, NetBoxModelViewSet):
    queryset = Map.objects.select_related('scope_type').prefetch_related('tags')
    serializer_class = serializers.MapSerializer
    filterset_class = filtersets.MapFilterSet

    @action(detail=True, methods=['get'], url_path='cable-suggestions')
    def cable_suggestions(self, request, pk=None):
        """
        Cables in NetBox between racks or devices on this map that have no
        line on it yet, grouped by the two markers they connect. Read only.
        With ?hidden=true: the suggestions hidden on this map instead.
        """
        map_ = self.get_object()
        if request.query_params.get('hidden') in ('true', '1'):
            return Response({'results': cable_suggestions.hidden_routes(map_, request.user)})
        hidden = sum(len(ids) for ids in (map_.hidden_suggestions or {}).values())
        return Response({'results': cable_suggestions.suggestions(map_, request.user), 'hidden': hidden})

    @action(detail=True, methods=['post'], url_path='cable-suggestions/hide')
    def hide_cable_suggestions(self, request, pk=None):
        """
        Hides suggestions on this map so they are not listed again, or shows
        them again: {"routes": [{"type": "dcim.cable", "id": 12}], "hidden": true}.
        Needs permission to change the map.
        """
        map_ = self.get_object()
        if not request.user.has_perm('netbox_map.change_map', map_):
            raise PermissionDenied()
        routes = request.data.get('routes')
        if not isinstance(routes, list) or not all(isinstance(route, dict) for route in routes):
            raise ValidationError({'routes': 'A list of {"type": ..., "id": ...}.'})
        cable_suggestions.set_hidden(map_, routes, bool(request.data.get('hidden', True)))
        return Response({'hidden_suggestions': map_.hidden_suggestions})


class MapOverlayViewSet(NetBoxModelViewSet):
    queryset = MapOverlay.objects.select_related('map')
    serializer_class = serializers.MapOverlaySerializer
    filterset_class = filtersets.MapOverlayFilterSet
    # The image is a file upload.
    parser_classes = (JSONParser, FormParser, MultiPartParser)


class MapMarkerViewSet(VisibleRelationsAPIMixin, NetBoxModelViewSet):
    queryset = MapMarker.objects.select_related('map', 'object_type')
    serializer_class = serializers.MapMarkerSerializer
    filterset_class = filtersets.MapMarkerFilterSet


class MapShapeViewSet(VisibleRelationsAPIMixin, NetBoxModelViewSet):
    queryset = MapShape.objects.select_related('map')
    serializer_class = serializers.MapShapeSerializer
    filterset_class = filtersets.MapShapeFilterSet


def _limit(request):
    """The number of results asked for: 1 to 100, default 50."""
    try:
        return min(max(int(request.query_params.get('limit', 50)), 1), 100)
    except ValueError:
        return 50


class CableSearchView(APIView):
    """
    Cables for the editor's route picker and the "Route of" field, described
    by both ends instead of their label alone: GET ?q=<words>&limit=<n>
    (default 50)&end=<type> (only cables with an end of that type, a key of
    cable_search.END_FILTERS)&near=<app.model:id> (twice: the objects a
    route is drawn between; cables between them come first). Read only; lists only the cables the user may view.
    """
    permission_classes = [IsAuthenticatedOrLoginNotRequired]

    def get(self, request):
        limit = _limit(request)
        cables = Cable.objects.restrict(request.user, 'view')
        cables = cable_search.search(
            cables, request.query_params.get('q', ''), request.query_params.get('end', ''),
            cable_search.parse_near(request.query_params.getlist('near')),
        )[:limit]
        return Response({'results': [cable_search.describe(cable) for cable in cables]})


class WirelessSearchView(APIView):
    """
    Wireless links for the editor's route picker and the "Route of" field,
    described by both ends: GET ?q=<words>&limit=<n> (default 50)
    &near=<app.model:id> (twice: the objects a link is drawn between; links
    between them come first). Read only; lists only the links the user may view.
    """
    permission_classes = [IsAuthenticatedOrLoginNotRequired]

    def get(self, request):
        links = wireless_search.search(
            WirelessLink.objects.restrict(request.user, 'view'), request.query_params.get('q', ''),
            wireless_search.parse_near(request.query_params.getlist('near')),
        )[:_limit(request)]
        return Response({'results': [wireless_search.describe(link) for link in links]})


class TokenWritePermission(TokenPermissions):
    """
    Only the token check of NetBox's TokenPermissions: a read-only token
    can't write. The view checks the objects themselves.
    """

    def has_permission(self, request, view):
        return not isinstance(request.auth, Token) or self._verify_write_permission(request)

    def has_object_permission(self, request, view, obj):
        return True


class MarkerLocationView(APIView):
    """
    The location a device marker's device could get, when the device has
    none (locations.suggested_location()). GET: {"location": {"id", "display",
    "url"}} or {"location": null}. POST: gives the device that location, with
    NetBox's own checks and change log, and answers with the device's new
    location. Needs permission to change the device.
    """
    permission_classes = [IsAuthenticatedOrLoginNotRequired, TokenWritePermission]

    def _marker(self, request, pk):
        return get_object_or_404(
            MapMarker.objects.restrict(request.user, 'view').select_related('map', 'object_type'), pk=pk,
        )

    @staticmethod
    def _describe(location):
        if location is None:
            return {'location': None}
        return {'location': {'id': location.pk, 'display': str(location), 'url': location.get_absolute_url()}}

    def get(self, request, pk):
        return Response(self._describe(locations.suggested_location(self._marker(request, pk), request.user)))

    def post(self, request, pk):
        marker = self._marker(request, pk)
        # Worked out again here, so the browser can't send another location.
        location = locations.suggested_location(marker, request.user)
        if location is None:
            raise ValidationError({'location': 'No location can be set for this device from the map.'})
        try:
            locations.set_location(marker.object, location, request.user)
        except Device.DoesNotExist:
            raise PermissionDenied()
        except DjangoValidationError as error:
            raise ValidationError({'location': error.messages})
        return Response(self._describe(location))
