from django.urls import include, path

from utilities.urls import get_model_urls

from . import (
    assets,
    views,  # Also registers the views get_model_urls() finds
)

urlpatterns = [
    path('assets/<str:name>', assets.asset, name='asset'),
    path('overlays/<int:pk>/image/', views.OverlayImageView.as_view(), name='mapoverlay_image'),
    path('markers/<int:pk>/data/', views.MarkerDataView.as_view(), name='marker_data'),
    path('markers/<int:pk>/card/', views.MarkerCardView.as_view(), name='marker_card'),
    path('shapes/<int:pk>/card/', views.ShapeCardView.as_view(), name='shape_card'),
    # The addresses maps had before 0.2.0, so bookmarks and links keep working.
    path('', include(get_model_urls('netbox_map', 'map', detail=False))),
    path('<int:pk>/', include(get_model_urls('netbox_map', 'map'))),
    path('markers/', include(get_model_urls('netbox_map', 'mapmarker', detail=False))),
    path('markers/<int:pk>/', include(get_model_urls('netbox_map', 'mapmarker'))),
    path('overlays/', include(get_model_urls('netbox_map', 'mapoverlay', detail=False))),
    path('overlays/<int:pk>/', include(get_model_urls('netbox_map', 'mapoverlay'))),
    path('shapes/', include(get_model_urls('netbox_map', 'mapshape', detail=False))),
    path('shapes/<int:pk>/', include(get_model_urls('netbox_map', 'mapshape'))),
    # NetBox's menu marks every item whose address the page's address starts
    # with, so maps need their own. Links are made from these, as they come last.
    path('maps/', include(get_model_urls('netbox_map', 'map', detail=False))),
    path('maps/<int:pk>/', include(get_model_urls('netbox_map', 'map'))),
]
