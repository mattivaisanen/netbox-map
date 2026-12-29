"""
Reads the plugin's settings (PLUGINS_CONFIG) and warns about wrong values.

A value of the wrong type falls back to the default, so a mistake in
configuration.py never breaks a page. The warnings show up in manage.py
commands such as migrate. See docs/configuration.md for the settings.
"""
from django.core.checks import Warning, register

from netbox.plugins import get_plugin_config

PLUGIN = 'netbox_map'

# The type of each setting. None in configuration.py means "empty".
TYPES = {
    'base_layers': (list, tuple),
    'geocoder_url': str,
    'hover_fields': dict,
    'rack_elevation': bool,
    'default_colors': dict,
    'device_health': dict,
    'role_icons': dict,
    'suggest_front_ports': bool,
}


def get_setting(name):
    """The setting's value, or its default when it has the wrong type."""
    from . import config

    value = get_plugin_config(PLUGIN, name)
    if value is None or isinstance(value, TYPES[name]):
        return value
    return config.default_settings[name]


def hex_color(value):
    """'#rrggbb' from a hex color setting such as '4caf50', or None when it isn't one."""
    value = str(value or '').strip().lstrip('#').lower()
    if len(value) == 6 and all(c in '0123456789abcdef' for c in value):
        return f'#{value}'
    return None


def is_layer(layer):
    """Whether a base_layers entry can be shown: it needs an address."""
    return isinstance(layer, dict) and bool(layer.get('url') or layer.get('style'))


@register()
def check_settings(app_configs, **kwargs):
    """Runs with manage.py commands such as migrate. No database queries."""
    problems = []

    def warn(number, message):
        problems.append(Warning(f'{PLUGIN}: {message}', id=f'{PLUGIN}.W{number:03}'))

    for name, expected in TYPES.items():
        value = get_plugin_config(PLUGIN, name)
        if value is not None and not isinstance(value, expected):
            kind = expected[0] if isinstance(expected, tuple) else expected
            warn(1, f'{name} must be a {kind.__name__}. The default value is used.')
    for number, layer in enumerate(get_setting('base_layers') or [], start=1):
        if not is_layer(layer):
            warn(2, f'base_layers entry {number} is ignored because it has no url or style.')
    for kind, color in (get_setting('default_colors') or {}).items():
        if not hex_color(color):
            warn(3, f"default_colors: the color of {kind} must be a hex value, for example '4caf50'.")
    return problems
