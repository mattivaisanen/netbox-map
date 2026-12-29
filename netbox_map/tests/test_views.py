import re
from datetime import timedelta
from pathlib import Path

from django.contrib.contenttypes.models import ContentType
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from dcim.models import Cable, CableBundle, Device, DeviceRole, FrontPort, Interface, Rack, RearPort
from netbox.plugins import get_plugin_config
from wireless.models import WirelessLink

from ..models import Map, MapMarker, MapOverlay, MapShape
from ..strings import TEXTS
from ..tables import MapOverlayTable
from .utils import PNG_1PX, grant, make_device, make_map, make_site, make_user


class PageTests(TestCase):
    def setUp(self):
        self.user = make_user('admin', is_superuser=True)
        self.client.force_login(self.user)

    def test_pages_load(self):
        map_ = make_map()
        MapMarker.objects.create(map=map_, object=make_device(), x=0, y=0)
        MapMarker.objects.create(map=map_, label='Entrance')
        for name, args in (
            ('map_list', []), ('map', [map_.pk]), ('map_add', []), ('map_edit', [map_.pk]),
            ('mapmarker_list', []), ('mapmarker_add', []), ('mapoverlay_list', []), ('mapoverlay_add', []),
            ('mapshape_list', []),
        ):
            with self.subTest(page=name):
                response = self.client.get(reverse(f'plugins:netbox_map:{name}', args=args))
                self.assertEqual(response.status_code, 200)
        self.assertContains(self.client.get(map_.get_absolute_url()), 'Entrance')
        # The lists of a map's parts are on its Objects tab, not under the map.
        objects = reverse('plugins:netbox_map:map_objects', args=[map_.pk])
        self.assertNotIn('panels', self.client.get(map_.get_absolute_url()).context)
        self.assertContains(self.client.get(objects), 'Entrance')

    def test_maps_have_their_own_address_and_the_old_one_works(self):
        map_ = make_map()
        plugin = reverse('plugins:netbox_map:mapmarker_list').removesuffix('markers/')
        self.assertEqual(reverse('plugins:netbox_map:map_list'), f'{plugin}maps/')
        self.assertEqual(map_.get_absolute_url(), f'{plugin}maps/{map_.pk}/')
        for old in ('', 'add/', f'{map_.pk}/', f'{map_.pk}/edit/', f'{map_.pk}/?edit=1'):
            with self.subTest(address=old):
                self.assertEqual(self.client.get(plugin + old).status_code, 200)

    def test_maps_list_counts_markers(self):
        map_ = make_map()
        MapMarker.objects.create(map=map_, label='Entrance')
        MapMarker.objects.create(map=map_, label='Exit')
        response = self.client.get(reverse('plugins:netbox_map:map_list'))
        self.assertContains(response, f'?map_id={map_.pk}">2</a>')

    def test_add_map_from_form(self):
        response = self.client.post(reverse('plugins:netbox_map:map_add'), {'name': 'Hall', 'base_layer': 'image'})
        self.assertEqual(response.status_code, 302)
        self.assertTrue(Map.objects.filter(name='Hall', base_layer='image').exists())


class APITests(TestCase):
    def setUp(self):
        self.user = make_user('api', is_superuser=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_create_map_and_marker(self):
        response = self.client.post('/api/plugins/map/maps/', {'name': 'Yard'}, format='json')
        self.assertEqual(response.status_code, 201, response.content)
        device = make_device()
        response = self.client.post('/api/plugins/map/markers/', {
            'map': response.json()['id'], 'object_type': 'dcim.device', 'object_id': device.pk, 'x': 5, 'y': 6,
        }, format='json')
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()['object']['name'], device.name)

    @override_settings(MEDIA_ROOT='/tmp/netbox-map-tests')
    def test_upload_overlay(self):
        map_ = make_map()
        response = self.client.post('/api/plugins/map/overlays/', {
            'map': map_.pk, 'name': 'Plan', 'image': SimpleUploadedFile('plan.png', PNG_1PX),
        }, format='multipart')
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()['map']['id'], map_.pk)
        self.assertIn(f"/overlays/{response.json()['id']}/image/", response.json()['image_url'])

    def test_marker_object_type_limited(self):
        map_ = make_map()
        response = self.client.post('/api/plugins/map/markers/', {
            'map': map_.pk, 'object_type': 'netbox_map.mapshape', 'object_id': 1, 'x': 0, 'y': 0,
        }, format='json')
        self.assertEqual(response.status_code, 400, response.content)

    def test_cable_search_tells_same_label_cables_apart(self):
        # Two cables both labelled "24", on different patch panels.
        switch = make_device('sw01')
        panels = {}
        for name in ('pp-north', 'pp-south'):
            panel = make_device(name)
            panels[name] = FrontPort.objects.create(device=panel, name='24', type='8p8c')
        for i, name in enumerate(panels):
            port = Interface.objects.create(device=switch, name=f'Gi1/0/{i + 1}', type='1000base-t')
            Cable(label='24', a_terminations=[port], b_terminations=[panels[name]]).save()

        url = reverse('plugins-api:netbox_map-api:cable_search')
        found = self.client.get(url, {'q': '24 south'}).json()['results']
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]['display'], 'sw01 Gi1/0/2 \u2194 pp-south 24')
        self.assertEqual(found[0]['detail'], 'Cable 24 \u00b7 Site A')
        # Port names are searched too, and every cable shows its ends.
        self.assertEqual(len(self.client.get(url, {'q': 'Gi1/0/1'}).json()['results']), 1)
        self.assertEqual(len(self.client.get(url, {'q': '24'}).json()['results']), 2)

        # The "ends" filter: only cables with an end of that type.
        rear = RearPort.objects.create(device=Device.objects.get(name='pp-north'), name='R1', type='8p8c')
        uplink = Interface.objects.create(device=switch, name='Te1/1/1', type='10gbase-x-sfpp')
        Cable(label='24', a_terminations=[uplink], b_terminations=[rear]).save()

        def count(**params):
            return len(self.client.get(url, params).json()['results'])

        self.assertEqual(count(q='24'), 3)
        self.assertEqual(count(q='24', end='rearport'), 1)
        self.assertEqual(count(q='24', end='frontport'), 2)
        self.assertEqual(count(end='console'), 0)
        # An unknown type is ignored rather than an error.
        self.assertEqual(count(q='24', end='nonsense'), 3)

    def test_cable_search_finds_cable_number_first(self):
        # Many cables to ports named "24", and one cable labelled "24".
        switch = make_device('sw01')
        panel = make_device('pp-west')
        for i in range(15):
            port = Interface.objects.create(device=switch, name=f'Gi1/0/24{i}', type='1000base-t')
            front = FrontPort.objects.create(device=panel, name=f'24-{i}', type='8p8c')
            Cable(label=f'x{i}', a_terminations=[port], b_terminations=[front]).save()
        port = Interface.objects.create(device=switch, name='Gi2/0/1', type='1000base-t')
        front = FrontPort.objects.create(device=panel, name='B1', type='8p8c')
        labelled = Cable(label='24', a_terminations=[port], b_terminations=[front])
        labelled.save()
        unlabelled = Cable(a_terminations=[Interface.objects.create(device=switch, name='Gi2/0/2', type='1000base-t')],
                           b_terminations=[FrontPort.objects.create(device=panel, name='B2', type='8p8c')])
        unlabelled.save()

        url = reverse('plugins-api:netbox_map-api:cable_search')
        found = self.client.get(url, {'q': '24', 'limit': 12}).json()['results']
        self.assertEqual(found[0]['id'], labelled.pk)
        # A route drawn between two racks: the cable between them comes
        # first, marked as suggested. A search still narrows the list.
        site = make_site()
        racks = [Rack.objects.create(site=site, name=name) for name in ('R1', 'R2')]
        panels = []
        for rack in racks:
            device = make_device(f'pp-{rack.name}')
            device.rack = rack
            device.save()
            panels.append(FrontPort.objects.create(device=device, name='1', type='8p8c'))
        between = Cable(label='99', a_terminations=[panels[0]], b_terminations=[panels[1]])
        between.save()
        near = [f'dcim.rack:{racks[0].pk}', f'dcim.rack:{racks[1].pk}']
        found = self.client.get(url, {'q': '', 'near': near}).json()['results']
        self.assertEqual(found[0]['id'], between.pk)
        self.assertTrue(found[0]['suggested'])
        self.assertFalse(any(cable['suggested'] for cable in found[1:]))
        self.assertEqual(self.client.get(url, {'q': '24', 'near': near}).json()['results'][0]['id'], labelled.pk)
        self.assertEqual(self.client.get(url, {'q': 'R2', 'near': near}).json()['results'][0]['id'], between.pk)
        # Malformed or other objects are ignored.
        self.assertEqual(self.client.get(url, {'q': '24', 'near': ['x', 'dcim.region:1']}).status_code, 200)

        # A cable without a label is found by "#<ID>", as NetBox names it.
        found = self.client.get(url, {'q': f'#{unlabelled.pk}'}).json()['results']
        self.assertEqual([cable['id'] for cable in found], [unlabelled.pk])


    def test_cable_suggestions_between_racks_on_the_map(self):
        # Two racks with a patch panel each, three cables between the panels
        # (two of them in one cable bundle) and one cable inside rack 1.
        site = make_site()
        racks = [Rack.objects.create(name=f'R{i}', site=site) for i in (1, 2)]
        panels = []
        for rack in racks:
            panel = make_device(f'pp-{rack.name}')
            panel.rack = rack
            panel.save()
            panels.append(panel)
        port = {}
        for panel in panels:
            for n in range(1, 5):
                port[panel.name, n] = RearPort.objects.create(device=panel, name=str(n), type='8p8c', positions=1)
        bundle = CableBundle.objects.create(name='Trunk R1-R2')
        cables = []
        for n in (1, 2, 3):
            cable = Cable(label=str(n), a_terminations=[port['pp-R1', n]], b_terminations=[port['pp-R2', n]])
            cable.bundle = bundle if n < 3 else None
            cable.save()
            cables.append(cable)
        Cable(a_terminations=[port['pp-R1', 4]], b_terminations=[port['pp-R2', 4]]).save()
        map_ = make_map()
        markers = [MapMarker.objects.create(map=map_, object=rack, x=i, y=0) for i, rack in enumerate(racks)]
        url = reverse('plugins-api:netbox_map-api:map-cable-suggestions', args=[map_.pk])

        found = self.client.get(url).json()['results']
        self.assertEqual(len(found), 1)
        group = found[0]
        self.assertEqual((group['a'], group['b']), (markers[0].pk, markers[1].pk))
        self.assertEqual(group['cables'], 4)
        # The bundle first, as one route for its two cables, then the loose cables.
        self.assertEqual(
            [(route['type'], route['display']) for route in group['routes']],
            [('dcim.cablebundle', 'Trunk R1-R2'), ('dcim.cable', 'pp-R1 3 \u2194 pp-R2 3'),
             ('dcim.cable', 'pp-R1 4 \u2194 pp-R2 4')],
        )

        # A cable with a line on the map is no longer suggested, nor is a
        # bundle with one. Nothing was written by asking.
        cable_type = ContentType.objects.get_for_model(Cable)
        MapShape.objects.create(
            map=map_, kind='line', points=[[0, 0], [1, 0]], object_type=cable_type, object_id=cables[2].pk,
        )
        MapShape.objects.create(map=map_, kind='line', points=[[0, 0], [1, 0]], object=bundle)
        found = self.client.get(url).json()['results']
        self.assertEqual([route['display'] for route in found[0]['routes']], ['pp-R1 4 \u2194 pp-R2 4'])
        self.assertEqual(map_.shapes.count(), 2)

        # A wireless link between radios in the two racks is suggested after the cables.
        radios = [
            Interface.objects.create(device=panel, name='wlan0', type='ieee802.11ac') for panel in panels
        ]
        link = WirelessLink.objects.create(interface_a=radios[0], interface_b=radios[1], ssid='Hop')
        group = self.client.get(url).json()['results'][0]
        self.assertEqual((group['cables'], group['wireless']), (1, 1))
        self.assertEqual(group['routes'][-1]['type'], 'wireless.wirelesslink')
        self.assertEqual(group['routes'][-1]['id'], link.pk)
        MapShape.objects.create(map=map_, kind='line', points=[[0, 0], [1, 0]], object=link)
        self.assertEqual(self.client.get(url).json()['results'][0]['wireless'], 0)

        # A device with its own marker takes its cables from its rack's marker.
        device_marker = MapMarker.objects.create(map=map_, object=panels[1], x=2, y=0)
        found = self.client.get(url).json()['results']
        self.assertEqual((found[0]['a'], found[0]['b']), (markers[0].pk, device_marker.pk))

        # A hidden cable is not suggested again; shown again, it is.
        loose = Cable.objects.get(label='')
        hide = reverse('plugins-api:netbox_map-api:map-hide-cable-suggestions', args=[map_.pk])
        route = {'type': 'dcim.cable', 'id': loose.pk}
        self.assertEqual(self.client.post(hide, {'routes': [route], 'hidden': True}, format='json').status_code, 200)
        # It was the pair's last suggestion, so the pair is gone from the list.
        self.assertEqual(self.client.get(url).json()['results'], [])
        self.assertEqual(self.client.get(url).json()['hidden'], 1)
        self.assertEqual([r['id'] for r in self.client.get(url, {'hidden': 'true'}).json()['results']], [loose.pk])
        self.client.post(hide, {'routes': [route], 'hidden': False}, format='json')
        self.assertEqual(self.client.get(url).json()['results'][0]['cables'], 1)

        # Patch cords (an end on a front port) are left out unless the
        # setting asks for them.
        fronts = [FrontPort.objects.create(device=panel, name='f1', type='8p8c') for panel in panels]
        Cable(a_terminations=[fronts[0]], b_terminations=[fronts[1]]).save()
        self.assertEqual(self.client.get(url).json()['results'][0]['cables'], 1)
        with override_settings(PLUGINS_CONFIG={'netbox_map': {'suggest_front_ports': True}}):
            self.assertEqual(self.client.get(url).json()['results'][0]['cables'], 2)

        # Users who may not see the racks get no suggestions.
        viewer = make_user('viewer')
        grant(viewer, ['view'], Map)
        self.client.force_authenticate(viewer)
        self.assertEqual(self.client.get(url).json()['results'], [])


class HiddenObjectTests(TestCase):
    """Names of objects a user may not view stay out of pages and API answers."""

    def setUp(self):
        self.user = make_user('limited')
        for model in (Map, MapMarker, MapShape):
            grant(self.user, ['view', 'add', 'change'], model)
        self.client = APIClient()
        self.client.force_login(self.user)
        self.map = make_map()
        self.device = make_device('hidden-device')
        self.marker = MapMarker.objects.create(map=self.map, object=self.device, x=1, y=2)
        self.api = f'/api/plugins/map/markers/{self.marker.pk}/'

    def test_names_are_left_out(self):
        answer = self.client.get(self.api).json()
        self.assertEqual((answer['object_id'], answer['object']), (self.device.pk, None))
        markers = reverse('plugins:netbox_map:mapmarker_list')
        edit = reverse('plugins:netbox_map:mapmarker_edit', args=[self.marker.pk])
        objects = reverse('plugins:netbox_map:map_objects', args=[self.map.pk])
        for url in (self.api, markers, f'{markers}?export=table', self.map.get_absolute_url(), objects, edit):
            with self.subTest(url=url):
                self.assertNotContains(self.client.get(url), 'hidden-device')
        # Someone who may view the device sees its name in the same places.
        grant(self.user, ['view'], Device)
        self.client.force_login(type(self.user).objects.get(pk=self.user.pk))
        for url in (self.api, markers, self.map.get_absolute_url(), objects, edit):
            with self.subTest(url=url):
                self.assertContains(self.client.get(url), 'hidden-device')

    def test_new_markers_need_view_permission(self):
        other = make_device('hidden-too')
        body = {'map': self.map.pk, 'object_type': 'dcim.device', 'object_id': other.pk}
        response = self.client.post('/api/plugins/map/markers/', body, format='json')
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json(), {'object_id': [f'No object was found for this value: {other.pk}.']},
        )

    def test_edits_keep_the_hidden_object(self):
        response = self.client.patch(self.api, {'x': 9}, format='json')
        self.assertEqual(response.status_code, 200, response.content)
        response = self.client.post(
            reverse('plugins:netbox_map:mapmarker_edit', args=[self.marker.pk]),
            {'map': self.map.pk, 'x': 5, 'y': 6}, follow=True,
        )
        self.assertNotContains(response, 'hidden-device')
        self.marker.refresh_from_db()
        self.assertEqual((self.marker.x, self.marker.object), (5, self.device))

    def test_device_role_needs_view_permission(self):
        grant(self.user, ['view'], Device)
        self.client.force_login(type(self.user).objects.get(pk=self.user.pk))
        marker = self.client.get(self.map.get_absolute_url()).context['map_data']['markers'][0]
        # Neither the role nor an icon that gives it away.
        self.assertEqual((marker['role'], marker['icon']), (None, 'server'))
        # With permission to view roles, the role filter gets the role, and the pin its icon.
        grant(self.user, ['view'], DeviceRole)
        self.client.force_login(type(self.user).objects.get(pk=self.user.pk))
        marker = self.client.get(self.map.get_absolute_url()).context['map_data']['markers'][0]
        self.assertEqual((marker['role']['name'], marker['icon']), ('Router', 'router'))

    def test_hidden_maps_are_left_out(self):
        secret = make_map('Secret plan')
        shown = make_map('Shown plan', parent=secret)
        MapShape.objects.create(map=shown, kind='area', points=[[0, 0], [1, 0], [1, 1]], link=secret)
        user = make_user('one-map')
        grant(user, ['view'], MapShape)
        permission = grant(user, ['view'], Map)
        permission.constraints = {'name': 'Shown plan'}
        permission.save()
        self.client.force_login(user)
        for url in (shown.get_absolute_url(), reverse('plugins:netbox_map:map_list')):
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertContains(response, 'Shown plan')
                self.assertNotContains(response, 'Secret plan')


class ScriptTextTests(TestCase):
    def test_every_script_text_can_be_translated(self):
        assets = Path(__file__).resolve().parent.parent / 'assets'
        for name in ('map.js', 'export.js'):
            # Join texts split over lines ('a ' +\n 'b') first.
            script = re.sub(r"'\s*\+\s*\n\s*'", '', (assets / name).read_text())
            for text in re.findall(r"\bt\((?:[^'()]*\? )?'((?:[^'\\]|\\.)*)'", script):
                with self.subTest(script=name, text=text):
                    self.assertIn(text, TEXTS)


class ColorTests(SimpleTestCase):
    """Colors come from NetBox's theme, apart from the few named here."""
    ALLOWED = {
        'map.js': {'#2196f3'},  # DEFAULT_COLOR, saved with each new shape
        'models.py': {'2196f3'},  # the same color, as the field's default
        'export.js': {'#000', '#fff'},  # paper and ink of exported pictures
        # Not colors on a page: examples in texts, and a cable's number.
        '__init__.py': {'4caf50'},
        'settings.py': {'4caf50'},
        'health.py': {'4caf50'},
        'cable_search.py': {'#123'},
    }
    # '#rgb' to '#rrggbbaa', rgb() and hsl(), and NetBox's quoted 'rrggbb'.
    COLOR = re.compile(r"""#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(|(?<=['"])[0-9a-fA-F]{6}(?=['"])""")

    def test_no_fixed_colors(self):
        plugin = Path(__file__).resolve().parent.parent
        files = [plugin / 'assets' / name for name in ('map.css', 'map.js', 'export.js')]
        files += plugin.glob('templates/**/*.html')
        files += [path for path in plugin.rglob('*.py') if not {'tests', 'migrations'} & set(path.parts)]
        for path in files:
            with self.subTest(file=path.relative_to(plugin)):
                found = set(self.COLOR.findall(path.read_text()))
                self.assertEqual(found - self.ALLOWED.get(path.name, set()), set())


class ScriptEscapingTests(SimpleTestCase):
    def test_text_is_escaped_for_tags_and_attributes(self):
        assets = Path(__file__).resolve().parent.parent / 'assets'
        for name, function in (('map.js', 'escapeHtml'), ('export.js', 'escapeXml')):
            with self.subTest(script=name):
                body = (assets / name).read_text().split(f'function {function}(text) {{', 1)[1].split('\n  }\n', 1)[0]
                self.assertIn("""/[&<>"']/g""", body)


class OverlayImageTests(TestCase):
    def test_served_sandboxed_to_users_who_may_see_it(self):
        svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>'
        overlay = MapOverlay(map=make_map(), name='Plan', image=SimpleUploadedFile('plan.svg', svg))
        overlay.full_clean()
        overlay.save()
        self.client.force_login(make_user('viewer', is_superuser=True))
        response = self.client.get(overlay.image_url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'image/svg+xml')
        self.assertEqual(response['X-Content-Type-Options'], 'nosniff')
        self.assertIn('sandbox', response['Content-Security-Policy'])
        self.assertEqual(b''.join(response.streaming_content), svg)
        # Pages link the view, not the media file.
        table = MapOverlayTable(MapOverlay.objects.all())
        self.assertIn(overlay.image_url, table.rows[0].get_cell('image'))
        self.assertContains(self.client.get(overlay.map.get_absolute_url()), overlay.image_url)

        self.client.force_login(make_user('nobody'))
        self.assertEqual(self.client.get(overlay.image_url).status_code, 404)


class MapViewTests(TestCase):
    def setUp(self):
        self.user = make_user('viewer', is_superuser=True)
        self.client.force_login(self.user)

    def test_assets_are_served(self):
        response = self.client.get(reverse('plugins:netbox_map:asset', args=['map.js']))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'text/javascript')
        self.assertEqual(self.client.get(reverse('plugins:netbox_map:asset', args=['export.js'])).status_code, 200)
        self.assertEqual(self.client.get(reverse('plugins:netbox_map:asset', args=['secret.py'])).status_code, 404)

    def test_map_page_has_map_and_editor(self):
        map_ = make_map()
        MapMarker.objects.create(map=map_, object=make_device(), x=1, y=2)
        response = self.client.get(map_.get_absolute_url() + '?edit=1')
        self.assertContains(response, 'id="nbm-map-data"')
        self.assertContains(response, 'data-nbm-draw="area"')
        self.assertContains(response, 'export.js')

    def test_show_on_map_falls_back_to_the_rack(self):
        device = make_device()
        device.rack = Rack.objects.create(name='R1', site=device.site)
        device.save()
        map_ = make_map()
        marker = MapMarker.objects.create(map=map_, object=device.rack, x=1, y=2)
        response = self.client.get(device.get_absolute_url())
        self.assertContains(response, 'Show on Map')
        self.assertContains(response, f'{map_.get_absolute_url()}?marker={marker.pk}')

    def test_assigned_map_shows_on_site_page(self):
        site = make_site('Site C')
        make_map('Site C plan', scope_type=ContentType.objects.get_for_model(site), scope_id=site.pk)
        self.assertContains(self.client.get(site.get_absolute_url()), 'Site C plan')

    @override_settings(LOGIN_REQUIRED=False, EXEMPT_VIEW_PERMISSIONS=['*'])
    def test_hover_card_for_anonymous_viewers_when_login_is_not_required(self):
        marker = MapMarker.objects.create(map=make_map(), object=make_device(), x=1, y=2)
        self.client.logout()
        response = self.client.get(reverse('plugins:netbox_map:marker_card', args=[marker.pk]))
        self.assertEqual(response.status_code, 200)

    def test_hover_card(self):
        device = make_device()
        rack = Rack.objects.create(name='R9', site=device.site)
        map_ = make_map()
        device_marker = MapMarker.objects.create(map=map_, object=device, x=1, y=2)
        rack_marker = MapMarker.objects.create(map=map_, object=rack, x=3, y=4)
        label = MapMarker.objects.create(map=map_, label='Door', x=5, y=6)

        def card(marker):
            return self.client.get(reverse('plugins:netbox_map:marker_card', args=[marker.pk]))

        # Built-in fields: status as a badge, related objects by name.
        response = card(device_marker)
        self.assertContains(response, 'text-bg-green')
        self.assertContains(response, 'Box')
        self.assertNotContains(response, 'nbm-elevation')
        # Rack and position only for a device that is in a rack.
        self.assertNotContains(response, 'Position')
        device.rack = rack
        device.save()
        self.assertContains(card(device_marker), 'Position')
        # Racks show their elevation and are drawn square.
        self.assertContains(card(rack_marker), 'nbm-elevation')
        data = self.client.get(reverse('plugins:netbox_map:marker_data', args=[rack_marker.pk])).json()
        self.assertTrue(data['square'])
        # Configured fields; a name the object doesn't have is left out.
        config = {'netbox_map': {'hover_fields': {'dcim.device': ['serial', 'device_type.manufacturer', 'nonsense']}}}
        with self.settings(PLUGINS_CONFIG=config):
            response = card(device_marker)
        self.assertContains(response, 'Maker')
        self.assertNotContains(response, 'Nonsense')
        self.assertNotContains(response, 'text-bg-green')
        # Labels have no card.
        self.assertEqual(card(label).status_code, 404)

    def test_route_card_and_sidebar_data(self):
        bundle = CableBundle.objects.create(name='Trunk 7', description='Riser')
        parent = make_map('Building')
        map_ = make_map('Floor 2', parent=parent)
        line = MapShape.objects.create(map=map_, kind='line', points=[[0, 0], [1, 1]], object=bundle)
        response = self.client.get(reverse('plugins:netbox_map:shape_card', args=[line.pk]))
        self.assertContains(response, 'Trunk 7')
        self.assertContains(response, 'Riser')
        page = self.client.get(map_.get_absolute_url())
        data = page.context['map_data']
        self.assertEqual([step['label'] for step in data['place']], ['Building'])
        self.assertEqual(data['shapes'][0]['object'], f'dcim.cablebundle:{bundle.pk}')
        # The backgrounds are the configured ones (the defaults unless set locally).
        self.assertEqual(
            [layer['name'] for layer in data['tiles']['layers']],
            [layer['name'] for layer in get_plugin_config('netbox_map', 'base_layers')],
        )
        self.assertContains(page, 'id="nbm-sidebar"')

    def test_maps_grid_is_remembered(self):
        make_map(name='Plant')
        self.client.force_login(self.user)
        response = self.client.get(reverse('plugins:netbox_map:map_list') + '?view=grid')
        self.assertContains(response, 'nbm-map-card')
        # The choice sticks until the user picks the list again.
        self.assertContains(self.client.get(reverse('plugins:netbox_map:map_list')), 'nbm-map-card')
        response = self.client.get(reverse('plugins:netbox_map:map_list') + '?view=list')
        self.assertNotContains(response, 'nbm-map-card')

    def test_grid_pictures_show_the_start_view_with_areas_only(self):
        map_ = make_map(name='Harbour', rotation=30)
        MapMarker.objects.create(map=map_, label='Quay', x=24.90, y=60.10)
        MapShape.objects.create(map=map_, kind='area', points=[[24.95, 60.15], [24.96, 60.15], [24.96, 60.16]])
        MapShape.objects.create(map=map_, kind='line', points=[[24.95, 60.15], [25.00, 60.20]])
        response = self.client.get(reverse('plugins:netbox_map:map_list') + '?view=grid')
        self.assertContains(response, f'data-nbm-thumb="{map_.pk}"')
        data = response.context['thumbnail_data']
        picture = data['maps'][map_.pk]
        # Turned like the map; the area is drawn, the marker and line only widen the view.
        self.assertEqual(picture['rotation'], 30)
        self.assertEqual([shape['kind'] for shape in picture['shapes']], ['area'])
        self.assertEqual(picture['extent'], [[60.10, 24.90], [60.20, 25.00]])
        # Only tile backgrounds: the vector one needs WebGL.
        self.assertTrue(data['backgrounds'])
        self.assertTrue(all(layer.get('url') for layer in data['backgrounds']))

    def test_cables_named_by_both_ends(self):
        switch = make_device('sw01')
        port = Interface.objects.create(device=switch, name='Gi1/0/7', type='1000base-t')
        panel = FrontPort.objects.create(device=make_device('pp-east'), name='12', type='8p8c')
        cable = Cable(label='12', a_terminations=[port], b_terminations=[panel])
        cable.save()
        line = MapShape.objects.create(map=make_map(), kind='line', points=[[0, 0], [1, 1]], object=cable)

        # Sidebar and popups: the label, then both ends.
        data = self.client.get(line.map.get_absolute_url()).context['map_data']
        self.assertEqual(data['shapes'][0]['route_name'], '12 \u00b7 sw01 Gi1/0/7 \u2194 pp-east 12')
        # Hover card: both ends as the title, the label under it.
        card = self.client.get(reverse('plugins:netbox_map:shape_card', args=[line.pk]))
        self.assertContains(card, 'sw01 Gi1/0/7 \u2194 pp-east 12')
        self.assertContains(card, 'Cable 12')
        # "Route of": searches the plugin's cable search, the chosen cable named by its ends.
        form = self.client.get(reverse('plugins:netbox_map:mapshape_edit', args=[line.pk]))
        self.assertContains(form, reverse('plugins-api:netbox_map-api:cable_search'))
        self.assertContains(form, 'ts-description-field="detail"')
        self.assertContains(form, 'sw01 Gi1/0/7 \u2194 pp-east 12')

    def test_wireless_links(self):
        # A link between two racks' radios, and one elsewhere with the same SSID.
        site = make_site()
        racks = [Rack.objects.create(site=site, name=name) for name in ('Mast A', 'Mast B')]
        radios = []
        for rack in racks:
            device = make_device(f'radio-{rack.name[-1].lower()}')
            device.rack = rack
            device.save()
            radios.append(Interface.objects.create(device=device, name='wlan0', type='ieee802.11ac'))
        between = WirelessLink.objects.create(interface_a=radios[0], interface_b=radios[1], ssid='Backhaul')
        other = WirelessLink.objects.create(
            interface_a=Interface.objects.create(device=make_device('ap-1'), name='wlan0', type='ieee802.11ac'),
            interface_b=Interface.objects.create(device=make_device('cpe-1'), name='wlan0', type='ieee802.11ac'),
            ssid='Backhaul',
        )

        # The search lists links by both ends and matches their devices.
        url = reverse('plugins-api:netbox_map-api:wireless_search')
        found = self.client.get(url, {'q': 'cpe-1'}).json()['results']
        self.assertEqual([link['id'] for link in found], [other.pk])
        self.assertEqual(found[0]['display'], 'ap-1 wlan0 \u2194 cpe-1 wlan0')
        # Drawn between the two racks (either way round): that link is suggested first.
        near = [f'dcim.rack:{racks[1].pk}', f'dcim.rack:{racks[0].pk}']
        found = self.client.get(url, {'q': 'Backhaul', 'near': near}).json()['results']
        self.assertEqual([link['id'] for link in found], [between.pk, other.pk])
        self.assertTrue(found[0]['suggested'])
        self.assertFalse(found[1]['suggested'])

        # On the map: marked wireless, named by SSID and both ends, with its card.
        line = MapShape(map=make_map(), kind='line', points=[[0, 0], [1, 1]], object=between)
        line.full_clean()
        line.save()
        data = self.client.get(line.map.get_absolute_url()).context['map_data']
        self.assertTrue(data['shapes'][0]['wireless'])
        self.assertEqual(data['shapes'][0]['route_name'], 'Backhaul \u00b7 radio-a wlan0 \u2194 radio-b wlan0')
        self.assertIn('wirelesslink', data['search'])
        card = self.client.get(reverse('plugins:netbox_map:shape_card', args=[line.pk]))
        self.assertContains(card, 'radio-a wlan0 \u2194 radio-b wlan0')
        self.assertContains(card, 'Wireless link Backhaul')
        # "Route of" searches the plugin's wireless search.
        form = self.client.get(reverse('plugins:netbox_map:mapshape_edit', args=[line.pk]))
        self.assertContains(form, url)

    def test_descriptions_on_hover(self):
        device = make_device()
        device.description = 'Core switch'
        device.save()
        map_ = make_map()
        marker = MapMarker.objects.create(map=map_, object=device, x=1, y=2)
        label = MapMarker.objects.create(map=map_, label='Door', description='Key in box 4', x=3, y=4)
        area = MapShape.objects.create(map=map_, kind='area', points=[[0, 0], [1, 0], [1, 1]], description='Hall B')

        def card(marker):
            return self.client.get(reverse('plugins:netbox_map:marker_card', args=[marker.pk]))

        # No description of its own: the object's, under the name.
        self.assertContains(card(marker), 'nbm-card-description')
        self.assertContains(card(marker), 'Core switch')
        # Its own description wins.
        marker.description = 'Behind the door'
        marker.save()
        self.assertContains(card(marker), 'Behind the door')
        # Labels and shapes have theirs in the map's data (map.js shows them).
        data = self.client.get(map_.get_absolute_url()).context['map_data']
        descriptions = {m['label']: m['description'] for m in data['markers']}
        self.assertEqual(descriptions['Door'], label.description)
        self.assertEqual(data['shapes'][0]['description'], area.description)

    def test_marker_data_for_the_editor(self):
        device = make_device()
        marker = MapMarker.objects.create(map=make_map(), object=device, x=1, y=2)
        data = self.client.get(reverse('plugins:netbox_map:marker_data', args=[marker.pk])).json()
        self.assertEqual(
            (data['label'], data['object'], data['status']), (device.name, f'dcim.device:{device.pk}', 'green'),
        )

    def test_device_health_dot(self):
        device = make_device()
        marker = MapMarker.objects.create(map=make_map(), object=device, x=1, y=2)
        url = reverse('plugins:netbox_map:marker_data', args=[marker.pk])
        # Off until a field is set.
        self.assertIsNone(self.client.get(url).json()['health'])

        def dot(value, **health):
            data = {'last_seen': value} if value is not None else {}
            Device.objects.filter(pk=device.pk).update(custom_field_data=data)
            config = {'netbox_map': {'device_health': {'field': 'cf.last_seen', **health}}}
            with self.settings(PLUGINS_CONFIG=config):
                return self.client.get(url).json()['health']

        # Minutes since the device was last seen, against the default levels (5, 15).
        self.assertEqual(dot(2), {'color': 'var(--tblr-green)', 'title': 'Last seen: 2 min ago'})
        self.assertEqual(dot('10')['color'], 'var(--tblr-orange)')
        self.assertEqual(dot(60)['color'], 'var(--tblr-red)')
        # A time is turned into its age; own levels and unit.
        recent = (timezone.now() - timedelta(seconds=30)).isoformat()
        self.assertEqual(dot(recent, levels=[[1, '00ff00']], unit='hours')['color'], '#00ff00')
        # Without colors in the setting: NetBox's theme colors.
        self.assertEqual(dot(recent)['color'], 'var(--tblr-green)')
        # No value: gray, or no dot at all.
        self.assertEqual(dot(None)['color'], 'var(--tblr-gray-500)')
        self.assertEqual(dot(None)['title'], 'Last seen: no value')
        self.assertIsNone(dot(None, missing=''))


class DiscardTests(TestCase):
    """Discard next to Done puts the map back as it was when editing started."""

    def setUp(self):
        self.user = make_user('editor', is_superuser=True)
        # One client for pages and the REST API, so both share the session.
        self.client = APIClient()
        self.client.force_login(self.user)
        self.map = make_map()
        self.marker = MapMarker.objects.create(map=self.map, label='Gate', x=0, y=0)
        self.shape = MapShape.objects.create(map=self.map, kind='circle', points=[[0, 0]], radius=1)

    def start_editing(self):
        response = self.client.get(self.map.get_absolute_url() + '?edit=start')
        self.assertRedirects(response, self.map.get_absolute_url() + '?edit=1', fetch_redirect_response=False)

    def end_editing(self, discard):
        url = reverse('plugins:netbox_map:map_edit_end', args=[self.map.pk])
        response = self.client.post(url, {'discard': '1'} if discard else {})
        self.assertEqual(response.status_code, 302)

    def make_changes(self):
        """The editor's own REST calls: move, delete, add, rotate."""
        api = '/api/plugins/map/'
        for method, url, body in (
            ('patch', f'{api}markers/{self.marker.pk}/', {'x': 10, 'y': 5}),
            ('delete', f'{api}shapes/{self.shape.pk}/', None),
            ('post', f'{api}markers/', {'map': self.map.pk, 'label': 'Added', 'x': 1, 'y': 1}),
            ('patch', f'{api}maps/{self.map.pk}/', {'rotation': 45}),
        ):
            response = getattr(self.client, method)(url, body, format='json')
            self.assertLess(response.status_code, 300, response.content)

    def test_marker_form_returns_to_the_editor(self):
        self.start_editing()
        page = self.client.get(self.map.get_absolute_url() + '?edit=1')
        data = {'map': self.map.pk, 'label': 'Dock', 'x': 1, 'y': 1}
        response = self.client.post(page.context['map_data']['add_marker_url'], data)
        self.assertRedirects(response, self.map.get_absolute_url() + '?edit=1', fetch_redirect_response=False)
        # Discard still undoes everything since Edit Map.
        self.end_editing(discard=True)
        self.assertFalse(MapMarker.objects.filter(label='Dock').exists())

    def test_discard_puts_everything_back(self):
        self.start_editing()
        self.assertFalse(self.client.get(self.map.get_absolute_url() + '?edit=1').context['edit_changed'])
        self.make_changes()
        self.assertTrue(self.client.get(self.map.get_absolute_url() + '?edit=1').context['edit_changed'])
        self.end_editing(discard=True)

        self.marker.refresh_from_db()
        self.map.refresh_from_db()
        self.assertEqual((self.marker.x, self.marker.y), (0, 0))
        self.assertTrue(MapShape.objects.filter(pk=self.shape.pk, radius=1).exists())
        self.assertFalse(MapMarker.objects.filter(label='Added').exists())
        self.assertEqual(self.map.rotation, 0)
        self.assertNotIn(f'netbox_map:edit:{self.map.pk}', self.client.session)

    def test_discard_skips_what_clashes_with_others(self):
        device = make_device()
        marker = MapMarker.objects.create(map=self.map, object=device, x=0, y=0)
        self.start_editing()
        self.make_changes()
        self.client.delete(f'/api/plugins/map/markers/{marker.pk}/')
        # Meanwhile someone else puts the same device on the map.
        theirs = MapMarker.objects.create(map=self.map, object=device, x=7, y=7)
        self.end_editing(discard=True)
        self.assertEqual(MapMarker.objects.get(object_id=device.pk, map=self.map), theirs)
        # The rest is still put back.
        self.marker.refresh_from_db()
        self.assertEqual(self.marker.x, 0)

    def test_done_keeps_changes(self):
        self.start_editing()
        self.make_changes()
        self.end_editing(discard=False)
        self.marker.refresh_from_db()
        self.assertEqual(self.marker.x, 10)
        self.assertFalse(MapShape.objects.filter(pk=self.shape.pk).exists())
        self.assertNotIn(f'netbox_map:edit:{self.map.pk}', self.client.session)

    def test_untouched_parts_by_others_stay(self):
        self.start_editing()
        other = APIClient()
        other.force_authenticate(make_user('colleague', is_superuser=True))
        response = other.post('/api/plugins/map/markers/', {'map': self.map.pk, 'label': 'Theirs'}, format='json')
        self.assertEqual(response.status_code, 201, response.content)
        self.end_editing(discard=True)
        self.assertTrue(MapMarker.objects.filter(label='Theirs').exists())
