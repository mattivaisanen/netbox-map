from types import SimpleNamespace

from django.test import SimpleTestCase, override_settings

from ..role_icons import DEVICE_ICON, guess_icon, role_icon


class RoleIconTests(SimpleTestCase):
    def test_common_role_words(self):
        for slug, name, icon in (
            ('security-cameras', 'Security Cameras', 'cctv'),
            ('access-sw', 'Access SW', 'router-network'),
            ('accesspoint', 'Access Point', 'access-point'),
            ('wireless-router', 'Wireless router', 'router'),
            ('fw', 'Perimeter FW', 'wall-fire'),
            ('mfp', 'Printers', 'printer'),
            ('monitoring', 'Monitoring servers', 'server'),
        ):
            with self.subTest(name=name):
                self.assertEqual(guess_icon(slug, name), icon)
        self.assertIsNone(guess_icon('misc', 'Miscellaneous'))

    def test_setting_wins_and_bad_names_are_skipped(self):
        role = SimpleNamespace(slug='misc', name='Miscellaneous')
        self.assertEqual(role_icon(role), DEVICE_ICON)
        with override_settings(PLUGINS_CONFIG={'netbox_map': {'role_icons': {'misc': 'mdi-cctv'}}}):
            self.assertEqual(role_icon(role), 'cctv')
        with override_settings(PLUGINS_CONFIG={'netbox_map': {'role_icons': {'misc': 'bad" onclick'}}}):
            self.assertEqual(role_icon(role), DEVICE_ICON)
