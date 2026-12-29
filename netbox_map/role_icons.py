"""
Icons for device markers by device role: a camera icon for cameras, a
printer for printers, and so on.

NetBox's device roles have no icon of their own, so the icon is found from
the role's slug and name: a role called "Core switches" or "access-sw"
gets the switch icon without any setup. When a word is not recognized, or
the wrong icon is found, the `role_icons` setting names the icon for a role
by its slug. A marker's own icon always wins over both.

Icons are Material Design Icons, which NetBox already ships, named without
the "mdi-" prefix.
"""
import re

from .settings import get_setting

# The icon of a device whose role matches nothing.
DEVICE_ICON = 'server'

# Words found in role slugs and names, and their icon. The first entry with
# a matching word wins, so more specific entries come first: a "wireless
# router" is a router, a "firewall switch" is a firewall.
#
# A word matches a whole word of the role (camera, cameras), or the start of
# one when it is four or more letters long (printer, printers, printserver).
# Words with a space match the role's words written together or apart
# ("access point", "access-points", "accesspoint").
ROLE_WORDS = (
    (('firewall', 'fw', 'ngfw', 'utm'), 'wall-fire'),
    (('camera', 'cam', 'cctv', 'nvr', 'surveillance'), 'cctv'),
    (('printer', 'print', 'mfp', 'plotter'), 'printer'),
    (('load balancer', 'loadbalancer', 'lb', 'adc'), 'scale-balance'),
    # The classic router symbol: a circle with arrows.
    (('router', 'gateway', 'gw'), 'router'),
    (('access point', 'ap', 'wap', 'wifi', 'wlan', 'wireless'), 'access-point'),
    # A flat box with ports. MDI's own "switch" icon looks like a tower.
    (('switch', 'sw'), 'router-network'),
    (('storage', 'nas', 'san'), 'nas'),
    (('ups', 'battery'), 'battery-charging-high'),
    (('pdu', 'power'), 'power-socket-eu'),
    (('phone', 'voip', 'telephone'), 'phone-voip'),
    (('console', 'terminal server', 'kvm'), 'console'),
    (('patch panel', 'patchpanel', 'patch'), 'ethernet'),
    (('modem', 'ont', 'cpe'), 'router-wireless'),
    (('laptop', 'notebook'), 'laptop'),
    (('workstation', 'desktop', 'pc', 'computer'), 'desktop-tower'),
    # Not "monitor": it would also match monitoring servers.
    (('display', 'screen', 'signage'), 'monitor'),
    (('door', 'access control', 'badge', 'card reader'), 'door-closed-lock'),
    (('sensor', 'environment', 'temperature'), 'thermometer'),
    (('server', 'host', 'hypervisor', 'compute', 'esxi', 'blade'), 'server'),
)

# Only plain icon names reach the page: letters, digits and hyphens.
ICON_NAME = re.compile(r'^[a-z0-9-]+$')


def _words(text):
    """The lowercase words of a slug or name: 'Core-Switches 2' gives ['core', 'switches', '2']."""
    return re.findall(r'[a-z0-9]+', str(text or '').lower())


def _matches(keyword, words):
    """Whether one keyword of ROLE_WORDS is in the role's words (see ROLE_WORDS)."""
    parts = keyword.split()
    if len(parts) > 1:
        # Several words: written apart ("access point") or together ("accesspoint").
        joined = ' '.join(words)
        return ' '.join(parts) in joined or ''.join(parts) in ''.join(words)
    if len(keyword) >= 4:
        return any(word.startswith(keyword) for word in words)
    return keyword in words


def guess_icon(slug, name):
    """The icon ROLE_WORDS gives a role with this slug and name, or None."""
    words = _words(slug) + _words(name)
    for keywords, icon in ROLE_WORDS:
        if any(_matches(keyword, words) for keyword in keywords):
            return icon
    return None


def chosen_icons():
    """
    The `role_icons` setting as {role slug: icon name}. Names are trimmed,
    the "mdi-" prefix is dropped, and anything that isn't an icon name is
    skipped, so that a typo never breaks the page.
    """
    icons = {}
    for slug, icon in (get_setting('role_icons') or {}).items():
        icon = str(icon or '').strip().lower().removeprefix('mdi-')
        if ICON_NAME.match(icon):
            icons[str(slug)] = icon
    return icons


def role_icon(role, chosen=None):
    """
    The icon of a device with this role: the `role_icons` setting, else a
    guess from the role's words, else the plain device icon. `chosen` is
    chosen_icons(), read once per map; None reads it here.
    """
    if role is None:
        return DEVICE_ICON
    if chosen is None:
        chosen = chosen_icons()
    return chosen.get(role.slug) or guess_icon(role.slug, role.name) or DEVICE_ICON
