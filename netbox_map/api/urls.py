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
]
