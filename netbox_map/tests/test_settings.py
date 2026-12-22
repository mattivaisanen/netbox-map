from django.test import SimpleTestCase, override_settings

from ..settings import check_settings, get_setting


class SettingsTests(SimpleTestCase):
    def test_wrong_values_warn_and_fall_back(self):
        self.assertEqual(check_settings(None), [])
        wrong = {'default_colors': {'rack': 'blue'}, 'hover_fields': ['status'], 'base_layers': [{'name': 'Streets'}]}
        with override_settings(PLUGINS_CONFIG={'netbox_map': wrong}):
            self.assertEqual([problem.id for problem in check_settings(None)], [
                'netbox_map.W001', 'netbox_map.W002', 'netbox_map.W003',
            ])
            self.assertEqual(get_setting('hover_fields'), {})
