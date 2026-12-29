from django.contrib.contenttypes.models import ContentType
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from dcim.models import Device, Location

from .. import viewer
from ..models import MapMarker, MapShape
from .utils import grant, make_device, make_map, make_site, make_user


class DeviceLocationTests(TestCase):
    def setUp(self):
        site = make_site()
        self.building = Location.objects.create(site=site, name='Building 1', slug='building-1')
        self.room = Location.objects.create(site=site, name='Room 101', slug='room-101', parent=self.building)
        location_type = ContentType.objects.get_for_model(Location)
        self.map = make_map(scope_type=location_type, scope_id=self.building.pk)
        # A floor plan of the room, opened from an area on the building's map.
        room_map = make_map('Room 101 plan', scope_type=location_type, scope_id=self.room.pk)
        MapShape.objects.create(map=self.map, kind='area', points=[[0, 0], [10, 0], [10, 10], [0, 10]], link=room_map)
        self.device = make_device()
        self.user = make_user('editor')
        grant(self.user, ['view', 'add', 'change'], MapMarker)
        grant(self.user, ['view'], Location)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def url(self, marker):
        return reverse('plugins-api:netbox_map-api:marker_location', args=[marker.pk])

    def test_narrowest_location_is_set_with_permission_only(self):
        marker = MapMarker.objects.create(map=self.map, object=self.device, x=5, y=5)
        # Without permission to change the device, nothing is offered or changed.
        self.assertIsNone(self.client.get(self.url(marker)).json()['location'])
        self.assertEqual(self.client.post(self.url(marker)).status_code, 400)
        grant(self.user, ['view', 'change'], Device)
        # A fresh user object: NetBox caches permissions on the old one.
        self.client.force_authenticate(type(self.user).objects.get(pk=self.user.pk))
        self.assertEqual(self.client.get(self.url(marker)).json()['location']['id'], self.room.pk)
        self.assertEqual(self.client.post(self.url(marker)).status_code, 200)
        self.device.refresh_from_db()
        self.assertEqual(self.device.location, self.room)

    def test_outside_the_area_the_map_location_is_offered(self):
        grant(self.user, ['view', 'change'], Device)
        marker = MapMarker.objects.create(map=self.map, object=self.device, x=50, y=50)
        self.assertEqual(self.client.get(self.url(marker)).json()['location']['id'], self.building.pk)

    def test_search_lists_the_map_place_first(self):
        grant(self.user, ['view'], Device)
        sources = viewer._search_sources(make_map('Room 101 detail', parent=self.map), self.user)
        # A submap without a place of its own uses its parent's.
        groups = [group['filter'] for group in sources['device']['groups']]
        # Then devices at the site that have no location yet.
        site = self.building.site_id
        self.assertEqual(groups, [f'location_id={self.building.pk}', f'site_id={site}&location_id=null'])
        self.assertEqual(sources['device']['other_heading'], 'Not in Building 1')
        self.assertNotIn('?', sources['device']['url'])
