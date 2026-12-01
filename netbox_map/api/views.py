"""REST API: /api/plugins/map/."""
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from dcim.models import Cable
from netbox.api.authentication import IsAuthenticatedOrLoginNotRequired
from netbox.api.viewsets import NetBoxModelViewSet
from wireless.models import WirelessLink

from .. import cable_search, cable_suggestions, filtersets, wireless_search
from ..models import Map, MapMarker, MapOverlay, MapShape
from . import serializers


class MapViewSet(NetBoxModelViewSet):
    queryset = Map.objects.select_related('parent', 'scope_type').prefetch_related('tags')
    serializer_class = serializers.MapSerializer
    filterset_class = filtersets.MapFilterSet

    @action(detail=True, methods=['get'], url_path='cable-suggestions')
    def cable_suggestions(self, request, pk=None):
        """
        Cables in NetBox between racks or devices on this map that have no
        line on it yet, grouped by the two markers they connect. Read only.
        """
        return Response({'results': cable_suggestions.suggestions(self.get_object(), request.user)})


class MapOverlayViewSet(NetBoxModelViewSet):
    queryset = MapOverlay.objects.select_related('map')
    serializer_class = serializers.MapOverlaySerializer
    filterset_class = filtersets.MapOverlayFilterSet
    # The image is a file upload.
    parser_classes = (JSONParser, FormParser, MultiPartParser)


class MapMarkerViewSet(NetBoxModelViewSet):
    queryset = MapMarker.objects.select_related('map', 'object_type').prefetch_related('object')
    serializer_class = serializers.MapMarkerSerializer
    filterset_class = filtersets.MapMarkerFilterSet


class MapShapeViewSet(NetBoxModelViewSet):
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
