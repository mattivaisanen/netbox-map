# Changelog

## Unreleased

New:

- Markers and images can be deleted while editing a map: select **Delete**
  in a marker's popup, or the trash can next to an image's name. The
  NetBox object of a marker stays. **Discard** puts them back.
- Each map can have a default view: which switches under **Show** are off
  when the map opens, for example to show only devices and areas. Set it
  with **Save as Default** in the side panel while editing the map, or
  under **Default View** in the map form. **Reset to Default** goes back
  to it.
- A **Names** switch in the side panel hides the names next to markers and
  areas.
- A label moved by hand can be put back in its default position: select
  **Reset label position** in the marker's or shape's popup while editing
  the map, or in its edit form. The option shows only for moved labels.
- Markers close together on the screen are drawn smaller, down to half
  their size, so they don't cover each other. They grow back when you
  zoom in.
- Names on the map no longer cover each other or the markers. A marker's
  name moves above, to the right or to the left of it when the place below
  is taken, and is hidden when there is no room; rest the mouse on the
  marker to see it. An area's label moves up or down inside the area when
  markers are in the way. Labels moved by hand stay where they were put.
- The side panel of a map has a switch per device role under **Devices**,
  to show only the devices of some roles. The choice is remembered in the
  browser.
- Right-click on a map outside the editor offers **Edit Map** to users who
  may edit the map.
- When a device without a location is added to a map, the editor offers
  to set its location to the narrowest one the map knows for that spot:
  the location of a map that an area there opens, or else the map's own
  location. Only users who may change the device see the offer.

Changed:

- Zooming with a trackpad (pinch or two-finger scroll) is smooth: the map
  follows the fingers and settles on the nearest zoom step when they stop.
  A mouse wheel zooms with a short animation, by the same amount as before.
- **Add device** and **Add rack** first list what is in the map's region,
  site or location, then devices and racks at that site without a
  location. Typing searches all devices or racks, with those in the map's
  place first. A submap without a place of its own uses its parent map's.
- The side panel's switches are now remembered per map instead of once
  for all maps. Maps without a default view still start from the switches
  chosen before this change.
- Maps on device, rack, site and location pages show nothing when the
  mouse rests on them: no hover cards, tooltips or hidden names. A click
  still opens the object. The map's own page is unchanged.
- The hover card of a device that is not in a rack leaves out the rack and
  position.
- In the editor, a click or right-click on a marker, a line or the map
  closes the hover card. It comes back when the mouse leaves the object and
  returns. No hover card opens while a right-click menu is open.
- Device markers show an icon for their device role, such as a camera,
  printer, switch, server or firewall. The icon is found from words in the
  role's name; the new setting `role_icons` sets it for other roles.

Changed:

- Icons on light-colored markers, such as yellow ones, are dark so that
  they stay readable.
- The Map tab fits the browser window, so the page no longer scrolls. The
  map takes the height that is left after the header, tabs, editor toolbar
  and footer, and follows when the window or toolbar changes size. On a
  phone the side panel stays below the map.
- A map's page has two tabs: **Map** holds only the map and its side
  panel, and **Objects** holds the map's details and the lists of its
  submaps, markers, overlays and shapes.
- Device markers, and their dots in the side panel, take the color of
  their device role, so that switches, printers and other roles are told
  apart at a glance. A marker's own color still comes first. The device's
  status is still shown when the mouse rests on the marker.
- Lines and cables snap straight across or up and down less eagerly: only
  when within about 2 degrees, and never from more than 14 pixels away.
- When a line's point is dragged near a marker, junction or area, it snaps
  onto that object first, with a ring to show it, instead of lining up
  straight. Hold Alt to place the point freely.
- A junction that no line runs through yet is drawn twice as large, so it
  is easier to see and click.

Fixed:

- Map cards on rack, device and other object pages no longer show a black
  background in some Chrome and Edge setups. Their lines, areas and
  circles are now drawn on a canvas.

## 0.2.0 (2026-12-22)

New:

- **Suggest Cables** also lists the wireless links between racks and
  devices on the map that have no line yet, after the cables of each pair.
- More than four cables running together along the same way are drawn as
  one pipe (a trunk), in their color when they all share one, else light
  grey. Each cable shows again where it leaves the pipe, in order, so
  cables turning off at a junction don't cross; cables leaving together
  stay in a smaller pipe until they part. Resting the mouse on a trunk
  lists every cable in it.
- **Suggest Cables** can hide a suggestion, or all suggestions between two
  markers, so they are not listed again on that map. Hidden ones can be
  shown again from the bottom of the list.
- Cables on front ports (patch cords) are no longer suggested. The new
  `suggest_front_ports` setting brings them back.
- REST API: overlays have an `image_url`, the address that checks the user's
  permission, and uploads take the map as `map=<id>`.
- `python manage.py check` warns about wrong settings.

Changed:

- Names of objects and maps a user may not view are left out of lists,
  exports, map pages and the REST API (`object` and `scope` are then empty).
  Adding a marker or route needs permission to view its object.
- New overlay files get names that can't be guessed.
- Maps have their own address, `/plugins/map/maps/`. The old addresses keep
  working.
- Colors follow NetBox's theme, also on the map's zoom buttons and copyright
  line, and by default on device health dots. Colors picked for shapes or
  written in the settings stay as they are.
- Deleting a shape and **Discard** ask in a NetBox dialog instead of the
  browser's own.
- Buttons are named and styled like NetBox's own.
- **Add Marker** opens the right-click menu at the clicked spot, so devices,
  racks, map links and labels are added without leaving the map.
- A map with no image yet says so, with a button to add one.
- An empty list of maps says what a map is for.
- Python 3.12 or later is required, as NetBox 4.7 does.
- All texts are reviewed and use clear, standard English. *Look* is now
  *Appearance*, *Kind* is *Type* and *Route of* is *Route for*. Stored values,
  settings and API fields keep their names; column headings in exports and
  label texts in the API follow the new texts.

Fixed:

- Security: text shown on a map is now fully escaped. Updating is recommended.
- A cable with a point in the middle of a straight run no longer jogs
  sideways there when another cable leaves the bundle.
- Junctions are about as wide as the cables running through them, instead
  of much bigger, also when zoomed out.
- Cables hidden from the sidebar no longer leave their trunk on the map
  or push the cables still shown into lanes.
- A map card further down an object's page no longer shows a black
  background in Chrome and Edge. The map is now drawn when the card
  scrolls into view.
- Scrolling an object's page past its map card scrolls the page, instead
  of zooming the map until its background was gone. Hold Ctrl (Cmd on a
  Mac) while scrolling to zoom the card's map.
- The menu no longer marks **Maps** together with markers, overlays or shapes.
- Saving a marker from the form returns to the editor. It closed the editor
  before, and **Discard** then only undid later changes.
- **Discard** puts back what it can when another user changed the same map,
  instead of failing.
- An overlay whose image file is missing can be edited.
- Images with an unusable size or too many pixels are refused or read at a
  default size, instead of giving a server error.
- More kinds of unsafe SVG content are refused.
- The Markers column in the maps list shows the number of markers.
- MapLibre GL JS is updated to 5.24.2, with its security fixes.

## 0.1.0 (2026-12-01)

First release.

New:

- **Maps:** a world map or an image as the base layer. Maps can sit under
  other maps and be assigned to a region, site group, site or location.
  Each map opens fitted to the window, or at a saved start view (position,
  zoom and turn). The maps page shows a list or a grid of pictures, each
  showing how the map opens; every user's choice is remembered.
- **Backgrounds:** Simple, Regular and Satellite by default, switched in
  the side panel. Set your own tile or vector (MapLibre) backgrounds with
  `base_layers`, and line them up with each other per map. Image overlays
  (PNG, JPEG, GIF, WebP, SVG) with opacity and drawing order.
- **Markers:** any NetBox object, a link to another map, or a text label.
  Markers show the object's status color and name, a card with its
  details on hover (racks with their elevation), and an optional
  description. Device health dots show how recently a device was seen
  (`device_health`, off by default).
- **Shapes:** lines, areas, circles and junctions (manholes, poles, cable
  wells). Lines can be curved, attach to markers and junctions and follow
  them, and are dashed where they run under a higher area. Areas, lines
  and circles can open another map.
- **Cables:** a line can be tied to a cable, cable bundle, circuit or
  wireless link, and named by both of its ends. Lines sharing a way are
  drawn side by side in their own lanes, without crossing where they part
  or shifting when another leaves. Wireless links are dotted and straight.
- **Map editor:** right-click to add a device, rack, map link or label;
  drag markers and labels; draw and edit shapes, with snapping straight
  across or up and down (Shift always snaps, Alt never). **Back** in pick
  lists, place search on world maps, and **Discard** to put the map back
  as it was when editing started.
- **Finding cables:** the cable picker searches both ends, label, site and
  rack, filters by type of end, and lists cables already running between
  the two markers first; the wireless link picker does the same.
  **Suggest cables** lists the NetBox cables between markers on the map
  that have no line yet, with **Add** and **Add all**.
- **Side panel:** where the map is, the background, switches to hide kinds
  of things, linked maps, and the racks, devices, cables and wireless
  links on the map. Picking one marks it on the map and zooms to it.
- **Show on map** on every object on a map (devices fall back to their
  rack, location or site), and map panels on region, site group, site,
  location and rack pages.
- Save a map as PNG, SVG or PDF.
- REST API under `/api/plugins/map/`.
- Settings for the tile server, place search server, hover card fields
  and default colors. See docs/configuration.md.
- Translatable menus and buttons. Hover cards work for anonymous viewers
  when NetBox doesn't require a login.
- `prepare_map_uninstall` removes NetBox's rows about maps before
  uninstalling.

Fixed:

- SVG overlays can no longer run scripts: the upload check reads the
  parsed file, and overlays are served with headers that block scripts.
- The REST API takes only the marker object types the marker form takes.

Upgrading from a development version:

- Run `python manage.py migrate`: this release adds marker and shape
  descriptions and wireless link routes.
- The plugin's address is now `/plugins/map/` (and `/api/plugins/map/`),
  was `/plugins/maps/`. Update bookmarks and API scripts.
- The early development migrations are squashed into one; `migrate`
  records it as applied on a database that has them all.
