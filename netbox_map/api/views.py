"""REST API: /api/plugins/map/."""
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from dcim.models import Cable
from netbox.api.authentication import IsAuthenticatedOrLoginNotRequired
from netbox.api.viewsets import NetBoxModelViewSet

from .. import cable_search, filtersets
from ..models import Map, MapMarker, MapOverlay, MapShape
from . import serializers


class MapViewSet(NetBoxModelViewSet):
    queryset = Map.objects.select_related('parent', 'scope_type').prefetch_related('tags')
    serializer_class = serializers.MapSerializer
    filterset_class = filtersets.MapFilterSet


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


class CableSearchView(APIView):
    """
    Cables for the editor's route picker, described by both ends instead of
    their label alone: GET ?q=<words>&limit=<n>. Read only; lists only the
    cables the user may view.
    """
    permission_classes = [IsAuthenticatedOrLoginNotRequired]

    def get(self, request):
        try:
            limit = min(max(int(request.query_params.get('limit', 12)), 1), 50)
        except ValueError:
            limit = 12
        cables = Cable.objects.restrict(request.user, 'view')
        cables = cable_search.search(cables, request.query_params.get('q', ''))[:limit]
        return Response({'results': [cable_search.describe(cable) for cable in cables]})
