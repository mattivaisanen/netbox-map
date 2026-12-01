# Changelog

## Unreleased

New:

- Wireless links can be drawn on maps. **Wireless** in the editor draws a
  line between two markers, then lists NetBox's wireless links by both
  ends (device and interface) with their SSID, site and rack; links
  between the two markers come first, marked **Suggested**. Wireless
  links are drawn dotted and straight, in their status color (or the new
  `wireless` default color), and keep apart from cable lanes. They show a
  card with both ends, status, SSID and distance, are listed in the side
  panel under **Wireless links** with their own **Show** switch, and are
  marked with moving stripes when picked there. The **Route of** field of
  a line can also be a wireless link.
- **Suggest cables** also lists the wireless links between racks and
  devices on the map that have no line yet, after the cables of each pair.
- **Discard** next to **Done** in the map editor puts the map back as it
  was when you clicked **Edit map**, and asks first if anything changed.
  Only your own changes are undone. A deleted image can't be brought back.
- Picking a device, rack or cable in the map's side panel marks it until
  something else is picked or the map is clicked: a device or rack gets
  the **Show on map** ring, a cable white stripes moving along a dark
  edge, easy to see on any cable color and without covering the cables
  beside it. The map zooms in a little less than before, so what is
  around it stays in view.
- Cables are named by what they connect, not only by their label (often
  just a port number, the same on every patch panel):
  - The cable list when drawing a cable route, and the **Route of** field,
    show device and port on both ends, with the cable's label, site and
    rack. Search matches all of these, so "sw01 24" finds cable 24 on sw01.
  - A filter under the cable search lists only cables with an end of one
    type: interfaces, front ports, rear ports, console ports, power, or
    circuits. The choice is kept while the map page is open.
  - Cables whose label is the search word come first: "24" lists cable 24
    before cables on ports with 24 in their name. A cable without a label
    is found by its ID, "#123".
  - A cable route drawn from one rack or device marker to another suggests
    the cables already running between those two first, marked
    **Suggested**.
  - **Suggest cables** in the editor lists the cables NetBox already has
    between racks and devices on the map that have no line yet, grouped
    by the two markers they connect. **Add** draws one as a line between
    the markers, **Add all** every cable of the pair. Cables of one cable
    bundle are offered as that bundle, one line.
  - The map sidebar and popups show the label followed by both ends.
  - A cable route's hover card has both ends as its title, the label
    under it.
- Lines, cables and areas snap straight across or up and down while you
  draw them or move their points, when they are nearly so. A guide shows
  what the point lines up with. Hold Shift to always snap, Alt to never.
- Cables and lines that share part of their way, or run so close they
  would cover each other, are drawn side by side there instead of on top
  of each other. Each takes the lane on the side it comes from or turns
  off to, so they don't cross where they part, and keeps its lane to its
  next corner instead of bending back where another cable leaves. Many
  cables turning a corner together bend side by side, inner ones staying
  inner. Side-by-side cables are drawn thinner, so a bunch stays tidy.
  Plain lines (roads, outlines) don't push cables aside.
- The light around cables under the mouse is a white glow with a dark
  edge, seen on cables of any color (it was yellow, and lost on yellow
  cables).
- Markers and shapes have a description, shown when the mouse rests on
  them. A device marker or cable route without one shows the device's or
  cable's own description.
- Device health dots: a small green, orange or red dot on device markers,
  from how old a value on the device is (a number such as minutes since
  last contact, or a date and time). Pick the field, unit, limits and
  colors with the `device_health` setting. Off by default.
- Fixed: world maps had no picture in the maps grid, only an icon. Every
  map's picture now shows exactly how the map opens: the same place, zoom
  and turn, with its background, images, areas and circles, but without
  markers, cables, lines or labels. Image-only maps show their whole start
  view too, not just their first image.
- Save a map as a PNG, SVG or PDF file with the download button under the
  zoom buttons. The file shows the map as it is on the screen.
- Maps, with a world map or an image as the base layer. A map can sit under
  another map and be assigned to a region, site group, site or location.
- Overlays: PNG, JPEG, GIF, WebP or SVG images on a map, with opacity and
  drawing order.
- Markers: any NetBox object, another map, or a text label at a point on a
  map. An object can be on many maps.
- Shapes: lines, areas and circles on a map.
- The map drawn on its page with Leaflet, fitted to the window. Markers
  show their object's status color and name; a marker for another map
  opens it.
- A button under the zoom buttons goes back to the start view.
- Map editor: right-click the map to add a device, rack, map link or label
  right there, picked from a search list. Drag markers, place markers that
  have no position yet, draw lines, areas and circles, move and stretch
  images and change their opacity.
- **Show on map** on the page of every object on a map (devices fall back to
  their rack, location or site), assigned maps on region, site group, site
  and location pages, and the rack's maps on rack pages.
- Settings for the world map's tile server: `tile_url`, `tile_attribution`
  and `max_zoom`. Tile requests carry NetBox's address as the referrer, as
  OpenStreetMap's tile servers require.
- Pages to list, add, change and delete all of these, and a REST API under
  `/api/plugins/map/`.
- Place search in the editor of world maps: a city, an address or a
  latitude and longitude, with a list to pick from when several places
  match. Set `geocoder_url` to use another search server.
- Background layers for world maps (Standard and Satellite by default),
  switched in the side panel and set with `base_layers`.
- Side panel beside the map: where the map is, the background, switches to
  hide kinds of things, linked maps, and the racks, devices and cables on
  the map.
- Cable routes: lines drawn on the map and tied to a cable, cable bundle
  or circuit, with that object's card on hover.
- Maps zoom further in, past the tile server's last level.
- Start view: a map can open at a saved position and zoom instead of fitted
  to everything.
- Maps can be turned, so north doesn't have to be up.
- Areas, lines and circles can open another map when clicked.
- Shape points are edited on the map: drag, add and remove points, move and
  resize circles. **Undo** removes the last point while drawing. The shape
  form keeps only label, color, link and, for circles, radius.
- Resting the mouse on a marker shows a card with the object's details in
  NetBox's style. Racks show their elevation next to their details and
  devices. The details are set with `hover_fields`.
- World maps zoom in half steps, which keeps map tiles sharp.
- While drawing, a dashed line shows where the next click goes.
- Line ends can be attached to markers, areas and circles on the map.
  Ends on a marker follow it, and lines between the same two things are
  drawn side by side.
- Shape levels: a line is dashed where it runs under an area or circle on
  a higher level, such as a cable under a street.
- Racks are drawn as squares and map links as diamonds.
- Junctions: points such as manholes, cable wells or poles that lines run
  through. A line attaches to every marker and junction it is drawn
  through, and follows them when they move. Lines between the same two
  points run side by side, and more than eight are drawn as one bundle.
  Resting the mouse on lines that run together, or on a junction, lists
  the cables, bundles and circuits there.
- Background layers can be lined up with each other by hand, per map:
  **Line up** in the side panel while editing.
- Lines and junctions take the mouse before areas, so a cable under a
  street area can still be pointed at and clicked.
- A cable route can be given its own color; until then it takes its
  cable's color, or its status color.
- Cards show sooner, and a card for lines that run together shows at once.
- Fixed: hairline gaps between map tiles at half zoom steps.
- Dashes under higher areas are longer, so they no longer look dotted.
- Curved lines: hold Ctrl while dragging a point to curve the whole line; a
  new point makes a sharp turn. **Curved** in the shape form switches it.
  Lines between the same two markers or junctions keep the same path, so
  changing one changes the others there, and a new line drawn between them
  takes it too.
- A line's end can be dragged onto another marker or junction to connect it
  there.
- `default_colors` setting: colors for devices, racks, other markers,
  cables, lines, areas, circles and junctions without their own.
- The maps page can show maps as a grid of cards; each user's choice of
  grid or list is remembered.
- Area and circle labels are always shown in their middle.
- Backgrounds by default: Simple (light gray, no names), Regular and
  Satellite. Simple is a vector map from OpenFreeMap: sharp at every
  zoom, no key needed.
- Vector backgrounds: a `base_layers` entry can give a MapLibre `style`
  instead of a tile `url`, with `labels: False` to hide all names.
  Saved PNG, SVG and PDF files include vector backgrounds.
- Labels can be moved: drag a marker's name or an area's label in the
  editor. The new place is saved.
- **Back** in the editor's pick lists: after choosing cable, bundle or
  circuit for a new route (or device, rack, map or label from the
  right-click menu), go back and choose again without redrawing.
- Lists under a map show the first 25 rows, with a link to all of them.
- Faster with many markers: names no longer slow down zooming, a map
  loads its objects' permissions in one query per kind, and lines are
  redrawn at most once a frame while an area is dragged.
- Fixed: grid lines between map tiles on high-resolution and scaled
  screens.
- When an object is deleted from NetBox, its markers leave every map.
- `prepare_map_uninstall` removes NetBox's rows about maps before the plugin
  is uninstalled.
- The map's menus, hints and buttons can be translated like the rest of
  NetBox.
- Hover cards work for anonymous viewers when NetBox doesn't require a
  login.

Fixed:

- An SVG overlay could hide a script from the upload check (another text
  encoding, or encoded characters in a link) and run it when its file was
  opened. The check now reads the parsed file, and overlays are served
  through the plugin with headers that stop scripts from running at all.
- The REST API took any object type for a marker; it now takes the same
  types as the marker form.
- Deleting objects that are on no map no longer costs database queries.

Upgrading from a development version:

- The plugin's address is now `/plugins/map/` (and `/api/plugins/map/`),
  was `/plugins/maps/`. Update bookmarks and API scripts.
- The development migrations are squashed into one. `migrate` records it
  as applied on a database that has them all.
