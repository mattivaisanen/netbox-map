from django.urls import path

from netbox.api.routers import NetBoxRouter

from . import views

router = NetBoxRouter()
router.register('maps', views.MapViewSet)
router.register('overlays', views.MapOverlayViewSet)
router.register('markers', views.MapMarkerViewSet)
router.register('shapes', views.MapShapeViewSet)

urlpatterns = router.urls + [
    # The route picker's cable search (cables listed by both ends).
    path('cable-search/', views.CableSearchView.as_view(), name='cable_search'),
    # The same for wireless links.
    path('wireless-search/', views.WirelessSearchView.as_view(), name='wireless_search'),
    # The location a device without one can get from where it is on a map.
    path('markers/<int:pk>/location/', views.MarkerLocationView.as_view(), name='marker_location'),
]
