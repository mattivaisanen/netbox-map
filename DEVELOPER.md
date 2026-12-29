# Developer guide

How the plugin is put together, and why.

## Ground rules

- **NetBox 4.7+ only**, through documented plugin extension points:
  generic views, `register_model_view`, `get_model_urls`, NetBox's form,
  table, filter set and REST API base classes. No monkey-patching.
- **No dependency on other plugins** and no Python packages beyond what
  NetBox installs. Images are read with Pillow, which NetBox already has.
  Leaflet 1.9.4 and MapLibre GL JS 5.24.2 are bundled in `assets/`;
  nothing is loaded from a CDN. `assets/VENDORED.md` records their
  versions and sources.
- **NetBox's own tables are never changed.** Everything lives in the
  plugin's tables; NetBox objects are referred to by type and ID. Removing
  the plugin (after `prepare_map_uninstall`) leaves NetBox as it was.
- **No database queries at startup.** Form querysets are lazy.

## Module map

| Module | Responsibility |
|---|---|
| `models.py` | `Map` (a NetBoxModel) and its change-logged parts `MapOverlay`, `MapMarker` and `MapShape`, with their validation. |
| `visibility.py` | Leaves objects and maps the user may not view out of pages, lists, exports and API answers. |
| `settings.py` | Reads the settings and warns about wrong values. |
| `images.py` | Overlay file checks: allowed types, unsafe SVG content, and reading the pixel size. |
| `strings.py` | The text `map.js` and `export.js` show, translated by Django and passed to the page. |
| `viewer.py` | Builds the JSON a map page hands to `map.js`: overlays, markers (with status color and icon), shapes, the user's rights and the API addresses. |
| `cable_search.py` | The route picker's cable search: matches and describes cables by both ends. |
| `wireless_search.py` | The same for wireless links: matches and describes them by both ends' devices and interfaces. |
| `cable_suggestions.py` | **Suggest Cables**: cables and wireless links NetBox has between the map's racks and devices with no line on the map yet. |
| `cards.py` | The card shown when the mouse rests on a marker or cable route: which fields, and how each value is shown. |
| `assets.py`, `assets/` | Leaflet, MapLibre GL, `map.js`, `export.js` and `map.css`, served by the plugin itself. |
| `assets/map.js` | Draws a map and runs the editor. |
| `assets/export.js` | Saves a map as PNG, SVG or PDF (the download button). |
| `template_content.py` | **Show on Map**, assigned maps on region/site/location pages, the rack's maps on rack pages. |
| `templatetags/netbox_map.py` | `{% map_asset %}`: an asset's address with the plugin version; `{% map_strings %}`: the scripts' text. |
| `edit_session.py` | **Discard** in the editor: a copy of the map kept in the user's session, put back on request. |
| `signals.py` | Removes markers of deleted objects, clears the assignment of maps whose region/site/location was deleted, deletes overlay files. |
| `views.py`, `forms.py`, `filtersets.py`, `tables.py`, `urls.py`, `navigation.py`, `search.py`, `api/` | Standard NetBox UI and REST API. |
| `management/commands/prepare_map_uninstall.py` | Removes NetBox rows about maps that would break NetBox pages once the plugin is gone. |

## Data model

- **Map** is a full NetBoxModel: change log, journal, tags, custom fields,
  Event Rules, search. `parent` makes submaps (`SET_NULL`, so deleting a
  building keeps its floors). `scope` is a generic relation limited to
  NetBox's location scope types (region, site group, site, location), the
  same set NetBox uses for prefix and cluster scopes.
- **MapOverlay**, **MapMarker** and **MapShape** are ChangeLoggedModels, like
  NetBox's image attachments: change-logged, without tags or custom fields.
  They have no page of their own; `get_absolute_url()` is their map's page,
  where they are listed. Their list, add, edit and delete views exist so
  permissions, change log links and bulk delete work as usual.
- **Positions** are plain `x`/`y` floats in the map's own units: longitude
  and latitude on a world map, pixels from the bottom-left corner on an
  image-only map. This is how Leaflet's `CRS.Simple` counts, so the map
  view can use the stored numbers as they are. Empty positions and corners
  mean "not placed yet", so objects can be added from forms or the API
  first and placed on the map later.
- **Shapes** store their points as a JSON list of `[x, y]` pairs. A circle is
  one point and a radius, a junction one point. `MapShape.clean()` checks
  the structure, including `ends`.

## Markers and deleted objects

A marker points at any public NetBox object type through a generic
relation, so the database does not remove it when the object goes.
`signals.object_deleted` listens to every `post_delete` (any public type can
be a marker, so there is no single sender), skips NetBox's bookkeeping apps
and the map's own parts, and deletes the object's markers one by one so each
deletion is change-logged.

To keep that cheap, the set of object types that are on any map (markers,
routes, map assignments) is kept in NetBox's cache. A delete of any other
type costs no query. Saving a marker, shape or map with a type not in the
set drops it; it also expires after five minutes, for rows written past
Django's signals. Receivers are connected in `signals.connect()`, called
from `ready()`, each with a `netbox_map:` `dispatch_uid`. A map assigned to a deleted
region, site group, site or location keeps existing with no assignment.

`Map` itself can be a marker's object (a link to another map). The
constraint `(map, object_type, object_id)` allows an object once per map;
text labels have no object and are not limited.

## Names of hidden objects

A user may see a map without seeing every object on it. NetBox's generic
views and API views get `VisibleRelationsMixin` or
`VisibleRelationsAPIMixin` (`visibility.py`), which load the generic
relations (`MapMarker.object`, `MapShape.object`, `Map.scope`) and the links
between maps with a `RestrictedPrefetch`. An object the user may not view
then reads as `None`, in tables, exports, `display` and API answers alike, at
no cost per row. The type and ID columns are untouched, so saving keeps the
object. Two places need care:

- NetBox's `clean()` loads the object again. The API reads the row afresh for
  its answer; the forms empty it again after saving (`HiddenObjectMixin`).
- A form would show a hidden object as empty and clear it on save, so
  `HiddenObjectMixin` leaves the field out.

New markers and routes are checked in the API serializers
(`VisibleObjectMixin`) and by the forms' restricted choices.

A view added for maps, markers or shapes needs the mixin, and no
`select_related()` on those relations, which would load them unrestricted.

## NetBox internals used

No monkey-patching, but these are not documented for plugins. Check them on a
new NetBox release:

| Internal | Used in |
|---|---|
| `utilities.fields.RestrictedGenericForeignKey`, `utilities.querysets.RestrictedPrefetch` | `visibility.py` |
| `utilities.forms.fields.GenericObjectChoiceField`, `utilities.forms.mixins.GenericObjectFormMixin` | `forms.py` |
| `netbox.context.events_queue` | `edit_session.py`, so a part that can't be put back sends no events |
| `dcim.constants.LOCATION_SCOPE_TYPES`, `dcim.forms.mixins.ScopedImportForm` | `models.py`, `forms.py` |
| Cached fields `_device`, `_rack`, `_location`, `_site`, `_interface_a_device`, `_interface_b_device` | cable and wireless searches, suggestions |

## Overlay images

Stored with a plain `FileField` under `MEDIA_ROOT/netbox-map/<map id>/`.
NetBox's `ImageField` uses Pillow to validate, and Pillow can't open SVG,
so `images.validate_image()` checks raster files with Pillow and SVG files
with `images.is_safe_svg()`. That parses the file first, so other encodings
(UTF-16) and character references (`&#58;`) can't hide anything, then
refuses scripts, event handlers, script links, embedded HTML, linked style
sheets and any DOCTYPE (entities could hide markup). Only new uploads are
checked, so an overlay whose file is gone can still be edited. No `defusedxml`: NetBox doesn't
ship it, and refusing DOCTYPEs removes the entity attacks it guards
against.

The check is the first line. The second: pages never link the media file.
`MapOverlay.image_url` points at `OverlayImageView`, which checks `view`
permission and serves the file with `Content-Security-Policy: sandbox` and
`X-Content-Type-Options: nosniff`, like netbox-theme's logos. A script that
got past the check still can't run there. The file name is in the address
(`?v=`), so the response is cached for good and a new file gets a new
address.

The pixel size is read on save when a new file comes in. Old files are
deleted after the transaction commits, when an overlay is deleted or its
image replaced.

## Drawing the map

`viewer.map_data()` collects what the browser needs, with the user's view
permissions applied (a marker whose object the user can't see is left
out). The page embeds it with `json_script` and calls
`NetBoxMap.render(element, data, options)`.

- **Coordinates:** stored as x/y, Leaflet wants `[lat, lng]` = `[y, x]`.
  `toLatLng()` and `fromLatLng()` in `map.js` are the only conversions.
- **Image-only maps** use `L.CRS.Simple`, so one map unit is one pixel of
  the image. An overlay without corners is drawn at `[0, 0]`–`[height,
  width]`.
- **Embedded maps** draw lines, areas and circles on one canvas
  (`CardCanvas`, own pane `nbmCanvas`) instead of Leaflet's SVG layers. In
  some Chrome and Edge setups an SVG layer over the background was painted
  solid black, hiding tiles and overlay images; hiding the SVG brought the
  background back, while opacity, isolation, translateZ, contain and
  will-change changes did not. One canvas, not one per pane, so the mouse
  reaches every shape; `_initPath` keeps the panes' drawing order. CSS
  colors (`var(--tblr-...)` and the `nbm-route-*`, `nbm-junction`,
  `nbm-bundle`, `nbm-select-*` classes in map.css) are read from the page
  when drawn, since a canvas takes only plain colors. The full map page
  still uses SVG.
- **Embedded maps** start only when their card is on screen
  (`renderWhenShown()`, IntersectionObserver).
- **Wheel and trackpad zoom** use `SmoothWheelZoom` (map option
  `smoothWheelZoom`) instead of Leaflet's `scrollWheelZoom`, which gathers
  wheel events for 40 ms and then jumps a whole step: choppy on a
  trackpad. The handler zooms on every animation frame toward a target,
  keeping the point under the pointer still, and settles on the nearest
  `zoomSnap` step after 120 ms without input. A trackpad pinch arrives as
  Ctrl + wheel (Safari: `gesture*` events). Like Leaflet's own `TouchZoom`
  it uses the private `_moveStart()`, `_move(…, {pinch: true})`,
  `_moveEnd()` and `_limitZoom()`; `pinch` keeps tile layers from loading
  each frame. Check these when updating Leaflet.
- **Embedded maps** (`inc/map_embed.html`, class `nbm-compact`) set
  `smoothWheelZoom: 'ctrl'` (`guardWheel()` shows the hint): a plain wheel
  scrolls the page, Ctrl/Cmd + wheel or a pinch zooms the map. Without this,
  scrolling past the card zoomed the map instead of scrolling the page.
- **Fitting:** everything placed is added to one bounds and the map starts
  with `fitBounds()`. A circle's bounds are worked out by hand, because
  Leaflet needs the map's view to compute them and the view isn't set yet.
  Labels are added after the view is set for the same reason.
- **Status colors:** markers use NetBox's own `text-bg-<color>` classes
  with the object's `get_status_color()`, so they match its badges and
  follow light and dark mode.
- **Tiles** are requested with `referrerPolicy: 'strict-origin-when-cross-origin'`.
  Django's default `Referrer-Policy: same-origin` would send no referrer,
  and OpenStreetMap blocks tile requests without one.
- `?marker=<id>` highlights one marker and zooms to it; **Show on Map**
  links use it.
- **Zoom:** world maps go to level 22. Each tile layer's `maxNativeZoom`
  is its `max_zoom`, so Leaflet enlarges the last real tiles beyond it.
  World maps use half zoom steps. Leaflet shows the nearest tile level, so
  at x.5 it shows the next level's tiles slightly shrunk, which stays
  sharp; at quarter steps tiles would be stretched and blurred. Image-only
  maps keep quarter steps.
- **Background layers:** one `MapTileLayer` per `base_layers` entry,
  one shown at a time (`setBaseLayer()`). Tiles are drawn one pixel larger
  than they are: at half zoom steps the browser rounds their edges and
  would leave hairline gaps. Leaflet blends tiles with `mix-blend-mode:
  plus-lighter`, which brightens the overlap into a grid, so these tiles
  use normal blending. `Map.layer_offsets` (`{name: [east, north]}`
  in meters) moves a layer to line up with the others: `setOffset()` turns
  meters into pixels at the tile zoom and adds them to each tile's
  position, and the tiles to load are worked out for the view moved back
  by the same amount. The choice is kept in
  `localStorage`, like the sidebar's switches; storage errors are ignored.
- **Vector backgrounds** (`VectorLayer`, a `base_layers` entry with
  `style`): MapLibre GL draws into a canvas the size of the map, in
  Leaflet's tile pane, and follows Leaflet's view on every move and zoom
  (`jumpTo`, MapLibre zoom = Leaflet zoom − 1 for its 512-pixel tiles).
  During Leaflet's zoom animation the canvas is scaled like an image.
  `maplibre-gl.js` (about 1 MB) is loaded by `loadMaplibre()` from beside
  `map.js` only when such a layer is first shown. The style is fetched by
  the plugin so `labels: false` can drop its `symbol` layers (all text and
  icons). Turned maps set MapLibre's bearing to minus the turn; a layer
  offset moves MapLibre's center back by the offset.
- **Start view:** `default_x`, `default_y` and `default_zoom` on the map,
  set together or not at all. The fit button goes back to it.
- **Place search** (`placeSearch()`, editor only): coordinates are parsed
  in the browser; anything else goes to `geocoder_url` (Nominatim's JSON
  API) on Enter, with the same referrer policy as the tiles. Nominatim's
  policy forbids search-as-you-type, so suggestions are the up to five
  results of that one search.

- **Labels** (`labelLayer()`): marker names and area labels are small
  markers in their own pane (`nbmLabels`), not Leaflet tooltips. A tooltip
  measures its size on every zoom and move, which forces a layout per
  label and made zooming slow with hundreds of markers; these are centered
  by CSS and never measured. A label is shown and hidden with its marker
  or shape (`followLayer()`). In the editor they can be dragged
  (`draggableLabel()`): a marker's name saves `MapMarker.label_offset`
  (screen pixels from below the marker), an area's label saves
  `MapShape.label_position` (a map point).
- **Permissions in bulk:** `viewer.visible_objects()` checks which of a
  map's objects the user may see with one query per kind of object, and
  objects are prefetched, so a map costs the same handful of queries
  however much is on it.
- **Default colors** (`default_colors`, read by `viewer.default_colors()`):
  a marker without a color takes its kind's default before its status
  color; a shape still in the color new shapes get (`DEFAULT_COLOR`) takes
  its kind's default.
- **Device health** (`health.py`, setting `device_health`): `viewer._marker()`
  adds `health` ({color, title} or None) to device markers. The setting is
  read once per map (`health.settings()`, defaults filled in). Custom
  fields are read from `custom_field_data` directly rather than `obj.cf`,
  which would look up the field definitions. A number is an age in `unit`;
  a date or time (object or ISO text) is aged against now. `markerIcon()`
  draws the dot as a sibling of the pin, not inside it, so a turned pin
  (map links) doesn't turn it; export.js draws it like any other box.
- **Maps page:** `MapListView` renders NetBox's table or, with `?view=grid`,
  cards (`inc/map_card.html`) of the filtered maps. The choice is kept in
  the user's NetBox preferences (`plugins.netbox_map.maps_view`).
- **Map pictures in the grid** (`thumbnails.py`, `thumbnails()` in
  map.js): each card is a small Leaflet map drawn with the same helpers as
  the map page (`backgroundLayer`, `overlayLayer`, `areaLayer`, the turned
  CRS), so rotation, layer offsets, circles and image-only maps match the
  page exactly. Only images, areas and circles are drawn; markers, lines
  and junctions are sent as one `extent` box, since the page's fit still
  counts them. The start zoom is lowered by log2 of card size / page map
  size (`mapPageSize()`, mirrors `.nbm-map` and `.nbm-sidebar`), with
  `zoomSnap: 0`, so the card shows the same stretch of map as the page.
  Cards are drawn when they scroll into view (IntersectionObserver) and
  take no input; the card's link gets the clicks. Backgrounds are the
  `base_layers` with a tile `url` only: a MapLibre map per card would run
  out of WebGL contexts. Cost: three queries for all cards (marker min/max,
  overlays, shapes), each restricted to what the user may view.

## Side panel

`buildSidebar()` fills the `<aside>` beside the map on the map's own page
(embedded maps have none) from the same page data: `place` (parent maps,
then the scope and its site), `submaps`, the markers and shapes. Every
drawn layer gets a category (`markerCategory()`, shape kind, `cable` for
routes, `wireless` for wireless links, `image`); the **Show** switches add and remove whole categories
from the map.

Clicking an item zooms to it (`focus()`: on world maps a marker to
`FOCUS_ZOOM`, a line no closer than `FOCUS_LINE_ZOOM`, with a
`FOCUS_MARGIN` share of the map left around it) and selects it
(`select()`). The selected marker gets the **Show on Map** ring
(`nbm-pin-highlight`). A selected line gets a dark casing with moving
white dashes (`drawSelection()`, `.nbm-select-*`) in the `nbmSelected` pane,
just above the lines. A glow behind the line was tried first: it was hard
to see on yellow cables and spread over the lanes beside it. The stripes
are at most a lane wide and follow the line's spans with their lane
offsets, so `drawLine()` redraws them whenever the lanes move. The
`?marker=` marker starts out selected. The start view's zoom to that
marker is not animated: an animation started while the page loads
could be left unfinished, which made the next zoom do nothing.

## Turned maps

Leaflet always draws north up, and the usual rotation add-ons patch
Leaflet's map internals. Instead, `turnedCrs()` wraps the CRS (EPSG:3857
or `CRS.Simple`) so its pixel space is the normal one rotated around the
origin. Markers, shapes, popups, dragging and clicks all go through the
CRS and need nothing more. Three things assume pixels run straight across
and get small subclasses:

- `TurnedTileLayer` (a `MapTileLayer`): the visible area is turned back to
  pick tiles, each tile is placed at its turned corner and rotated with
  CSS. The tile grid is fixed at
  `2^zoom` tiles across, with the usual wrapping in longitude.
- `TurnedImageOverlay`: placed by its top-left corner with a CSS
  translate and rotate, during zoom animation too.
- `TurnedCircle`: Leaflet measures the radius along the x axis, which
  shrinks once turned; it is measured as a distance instead.

`map.getBoundsZoom` is replaced on turned maps so fitting measures all four
corners of the area, not two.

## Cards

`markers/<id>/card/` and `shapes/<id>/card/` render
`inc/hover_card.html` from `cards.card_context()`. It uses NetBox's own
`card` and `attr-table` classes, so it follows NetBox's theme and any
theme plugin. `map.js` starts fetching it when the mouse arrives, shows it
after the mouse rests for 150 ms, keeps it, and places it beside the marker
(or the mouse, on a line) inside the map. Cards for bundles and junctions
(`listCard()`) are built in the browser from the page data, so they need
no request. The card stays open while the mouse is on it,
so its links can be clicked, and closes 300 ms after the mouse leaves.

A rack's card puts an `<img>` of NetBox's own elevation SVG
(`/api/dcim/racks/<id>/elevation/?render=svg`, so NetBox applies its own
permissions) beside its details and its devices.

## Lines: ends, lanes and levels

Each line is two things in `map.js` (see "Lines" there): a see-through
`HitLine` that takes the mouse, and the drawn pieces (`OffsetLine`) in a
layer group that comes and goes with it. `linePieces()` cuts the line where
it crosses the outline of a higher-`level` area or circle (in zoom-0
pixels) and dashes the pieces inside. `assignLanes()` splits each line into spans at its attached points ("anchors") and gives
lines spanning the same two anchors a lane each; `OffsetLine` moves the
projected points of a span sideways by lane × `LANE` px, with mitred
corners. Over `BUNDLE_AT` lines in one span are drawn once, as a bundle.
Junctions are about as wide as the lanes running through them (`sizeJunctions()`: packed for a trunk, two lanes for a bundle, at least 3 px radius), in screen pixels, so they stay small when zoomed out. Pieces are
recomputed when a line or an area changes (`relayout()` when the number
of points changes). The areas above a level are worked out once per
redraw (`coversAbove()`, cached in `state.covers`), each with a bounding
box so segments nowhere near it skip the crossing math; a dragged area
redraws lines at most once a frame (`drawAllLinesSoon()`).

`MapShape.ends` is `{"start": {...}, "end": {...}, "via": [{"point": i,
...}]}`, each target `{"marker": id}` or `{"shape": id}`. While drawing,
`snapTarget()` puts a click on a marker or junction within 22 px, or on the
nearest point of an area's or circle's outline within 14 px. Markers and
shapes ignore the mouse while a tool is on (`nbm-tool-on`) so the click
reaches the map. Reshaping a line keeps `ends` in step (`setAnchor()`,
`shiftAnchors()`): a dragged point attaches to what it is dropped on, or
comes loose. When a marker or junction is saved, `signals._follow` moves
the attached points (change logged); the editor moves them live during
the drag (`followAnchor()`).

**Curves:** `MapShape.smooth` lists the points a line bends smoothly
through. `linePath()` turns the points into the drawn path: a cubic
Hermite piece per segment in zoom-0 pixels, with Catmull-Rom tangents at
smooth points and the chord at sharp ones (so sharp-to-sharp stays
straight), plus `index` from each point to its place in the path. Spans,
dashes, halos and the hit line (`HitLine.nbmPath`) all use the path.
Reshaping keeps `smooth` in step (`shiftIndexes()`), and `shareSpans()`
copies a reshaped line's points and curves between two anchors to the
other lines there; `adoptPaths()` does the same for a newly drawn line.

**Corridors:** lines that run close together without sharing two anchors
are spread out by `assignCorridors()`, in pixels at the current zoom,
again after every `moveend`. Each span (or each anchor group, as one
"track" as wide as its lanes) is split into segments, filed in a 64 px
grid (`cellsOf()`, only within a screen of the view, as zoomed-in lines
are millions of pixels long). `alongside()` finds segments that are nearly
parallel (sine < 0.2) and within `CORRIDOR_PIXELS` over a shared stretch; each
segment is cut where others join or leave it, and `pieceOffset()` orders
the tracks across the way and spreads them `LANE` px apart around where
they are. The order is pairwise (`partingSide()`): `turnOff()` follows
both tracks forwards and backwards, around every corner they take
together, to where one turns off from the other, and the one turning
left goes left. "Left" is taken from the way they travel at that point,
so a pair keeps its order around corners and the lanes bend side by side
(inner stays inner) instead of crossing. A line merely running on after
the other ends is not a turn. Ties go by where the tracks are drawn, then
the lower track keeps to the right of its own way (again so the order
survives corners). Lines sharing lanes are drawn at `SHARED_WIDTH` (60 %)
of their width, `LANE` px apart. `shiftedPoints()` turns the per-piece offsets into
a path with mitred corners and gentle slants (`SLANT`, or twice the shift
when that is longer) at lane changes; the result
goes in `span.shifted` (as latlngs) and is drawn and highlighted instead
of the span's own path. Each group member's own lane is put into its
`span.shifted` as well (`span.laned`, so `OffsetLine` adds none), except
where the group runs together down a trunk's middle. Where more than
`TRUNK_AT` (4) lanes of cable routes run, the piece is a trunk: the lanes
keep their order (so cables leave it in order and don't cross at a T) but
are packed `TRUNK_LANE` px apart, group lanes too, and the lowest track
draws one pipe over that stretch, covering the packed lanes, into
`state.trunks` (pane `nbmTrunks`, above the lines; cleared on each run):
a dark edge (class `nbm-trunk`), then a fill in the cables' color when
they all share one, else light grey. All edges are drawn before any fill
so trunks joining end to end show no seam. The cables still run in their
packed lanes underneath, so each comes out of the pipe in order. A group of more than `TRUNK_AT` lines between the same two anchors gets a
trunk even with no other line beside it. Cables leaving a trunk together
stay packed on a smaller trunk until they part: a piece next to a trunk
piece along the track, with only lines from that trunk beside it, is
laid out again as a trunk (`pieceOffset(..., packed)`), repeated along
every track until nothing changes. Outside the editor the pipe takes the
mouse: `trunkCard()` lists every line on it and lights them up (in the
editor it stays out of the way of the lines on it). Past `TRUNK_MAX` (12) lanes the cables run together down the middle
of a `TRUNK_WEIGHT` pipe (`piece.together`) instead. Past `BUNDLE_AT`
lanes of plain lines nothing moves. Lines switched off in the sidebar
(layer not on the map) are left out of corridors. Along a straight run (`straightRuns()`:
segments in a row going the same way, so a point placed mid-way doesn't
break it) a line keeps the lane it has where the most lines run beside
it, as long as every other line beside it on that run is one of those (all of them keep
theirs, so they stay apart): lines leaving one by one don't make the rest
shift over and back, and a line running on alone keeps its lane to its
next corner (where the mitre takes up the change). Cable routes only share lanes
with cable routes, and plain lines with plain lines (`track.route`), so a
road or outline drawn beside a cable doesn't push it aside; moves under a
pixel are dropped. A line being dragged drops its corridors
until the next full redraw. Nothing here is saved.

**Straight pieces:** `alignPoint()` snaps a point being drawn or dragged
so the piece to a neighbor is exactly horizontal or vertical on the
screen (so it follows a turned map), when within `ALIGN_PIXELS` or
`ALIGN_SLOPE` of it; x and y snap separately, each to the nearest
neighbor. Shift forces it, Alt turns it off; Leaflet's Shift-drag box zoom
is off while drawing. On a map that isn't turned the neighbor's own
coordinate is used, so points line up exactly. Anchors (`snapTarget()`)
win over it.

**Descriptions:** `MapMarker.description` and `MapShape.description`
(migration 0002). `viewer.describe()` falls back to the object's own
description. Rendered cards (`cards.card_context(description=...)`) show
it under the name and drop a description row that says the same; labels,
plain lines, areas, circles and junctions get a card built in `map.js`
(`listCard()`).

Panes, bottom up: images (overlay pane), `nbmAreas`, `nbmHalo` (the light
behind hovered lines), `nbmLines`, `nbmJunctions`, markers, `nbmLabels`. Lines above
areas also get the mouse first.

## Cable routes

A route is a `MapShape` line with a generic relation (`object`) limited to
cables, cable bundles and circuits (`ROUTE_TYPES`). **Cable** in the editor
draws a line, then `pickRoute()` searches the three types through the REST
API; **Back** (`backButton()`) returns to the choice of type with the
drawn line kept. Cables are not searched through NetBox's cable list,
which shows and matches only the label (often just a port number), but
through the plugin's read-only `api/plugins/map/cable-search/`
(`cable_search.py`): each result reads "device port ↔ device port" with
the label and sites/racks below it, and every word of the query must match
the label, description, or an end's device, port, rack, location, site or
circuit ID. Ends are matched through `CableTermination` and its cached
`_device`/`_rack`/`_location`/`_site`; port names through a subquery per
named port model (`NAMED_ENDS`). `?end=<key>` keeps only cables with an
end of the types in `END_FILTERS`; the choices reach the picker as the
cable source's `filters` (`viewer._search_sources()`), and `searchList()`
draws them as a select. Results are restricted to cables the user may view.
Results are ordered by `rank` (see `search()`): cables between both
`?near=` objects (the markers the drawn route starts and ends on,
`routeEndObjects()` in `map.js`; devices, racks, locations or sites,
matched on the termination's cached `_device`/`_rack`/... fields) are
`suggested`, then exact label or `#ID` matches, then cables at one of the
`near` objects, then labels starting with a word, then the rest.

**Suggest Cables** works the other way round: without a drawn line, it
asks `api/plugins/map/maps/<id>/cable-suggestions/` (an `@action` on
`MapViewSet`, so the map's own view permission applies) for every cable
between two of the map's placed rack and device markers
(`cable_suggestions.suggestions()`). One query reads the cable ends at
those racks and devices from `CableTermination`'s cached `_device`/`_rack`;
an end on a device with its own marker belongs to that marker, else to its
rack's. Cables with both ends at one marker, cables already routed on the
map, and cables of a bundle routed on the map are left out, as are racks,
devices, cables and bundles the user can't view. At most `MAX_CABLES`
are looked at. Cables of one bundle that all run between the same pair
are offered as the bundle. `suggestCables()` in `map.js` shows them in a
panel and saves each line with the REST API like a drawn route, attached
to both markers (`ends`), with `adoptPaths()` so it follows a path other
lines between the pair already take. It reads only; nothing is saved until
**Add**. Wireless links are suggested too (`_wireless_pairs()`), matched on
each end's cached `_interface_a_device`/`_interface_b_device` and its rack
the same way, listed after the pair's cables (`wireless` counts them), and
saved straight, without `adoptPaths()`.

Hidden suggestions are kept on the map itself, in `Map.hidden_suggestions`
(`{"dcim.cable": [ids], "dcim.cablebundle": [...], "wireless.wirelesslink":
[...]}`), and left out like routed ones; a hidden bundle hides its cables.
They are changed only through `maps/<id>/cable-suggestions/hide/`
(`cable_suggestions.set_hidden()`), which needs change permission on the
map and saves it with a change log entry. `?hidden=true` on the list lists
the hidden ones instead, so the editor can show them again. Editing's
Discard puts the field back too (it is in `edit_session.MAP_FIELDS`).
Cables with a termination on a `FrontPort` (patch cords) are excluded with
one subquery unless `suggest_front_ports` is on.

The same naming is used wherever cables are listed. `viewer.route_name()`
gives cable routes "label · ends" for the sidebar and popups, with all
ends of a map's cables loaded in one batch (`cable_search.prefetch_ends()`).
`cards.card_context()` makes both ends a cable card's title and the label
its subtitle. The shape form's **Route for** is `forms.RouteChoiceField`, a
subclass of NetBox's `GenericObjectChoiceField`: after NetBox's own
`prepare()` has set up the object selector, it points a cable selector at
the cable search (`data-url`), shows `detail` under each option
(`ts-description-field`) and names the chosen cable the same way
(`label_from_instance`). It relies on `selected_model` and the object
subfield's widget, so check it when NetBox changes that field. A deleted cable leaves its line in place without the relation
(`signals.object_deleted`). Lines are drawn in their own color when it
isn't the default (`DEFAULT_COLOR`), else the cable's color, else with an
`nbm-route-<status color>` class whose CSS uses NetBox's color variables.

## Wireless links

A wireless link is a route like a cable (`ROUTE_TYPES` includes
`wireless.wirelesslink`; migration 0003 only changes the choices of
`MapShape.object_type`). **Wireless** in the editor draws a line that keeps
its points as clicked (no `adoptPaths()`: the link goes through the air,
not along the cables' way), then `pickRoute()` opens the wireless search
at once (`WIRELESS_KINDS`, one kind, so no choice and no **Back**). The
search is `api/plugins/map/wireless-search/` (`wireless_search.py`): words
match the SSID, description, or either interface's name, device, rack,
location or site; `?near=` ranks links between both markers first, matched
on the link's cached `_interface_a_device`/`_interface_b_device` (and their
rack, location or site), in either direction. Names, cards and the
**Route for** field work as for cables (`route_name()`, `card_context()`,
`RouteChoiceField.SEARCHES`); the card shows `distance` with its unit.

In `map.js`, shapes with `wireless` (set by `viewer._shape()`) are drawn
with `dots()` (round caps on almost zero-length dashes), at half opacity
instead of dashed under a higher area, in `default_colors.wireless` or
their status color. In `assignLanes()` their group key gets `|wireless`,
so links between the same two anchors share lanes with each other but not
with cables, and are never bundled; in `assignCorridors()` their
`track.route` is `'wireless'`, so they only make room for each other.

## Assets without collectstatic

Leaflet and `map.js` are served by `assets.asset()` from the package
folder, not as Django static files. Static files only reach NetBox's web
server through `collectstatic`, which a plugin installed into, or mounted
into, a container image after it was built never gets. The view serves a
fixed list of files with a week of browser caching; `{% map_asset %}` adds
the plugin version and the file's modification time to the address, so a
changed file is loaded at once.

## Saving a map as a file

`assets/export.js` builds the file in the browser from what Leaflet has
drawn, so it always matches the screen and needs no library and nothing on
the server. `buildSvg()` walks Leaflet's panes in their stacking order
(popups and tooltips left out) and turns each element into SVG:

- `<img>` (tiles, overlays) becomes `<image>`, read with `fetch()` into a
  `data:` address so the file stands on its own. A CSS filter on a
  background (a gray map) is painted into the picture on a canvas, as SVG
  viewers don't all know CSS filters. A server without CORS headers can't
  be read; that picture is left out and counted.
- Leaflet's `<svg>` (areas, lines, circles) is copied, with the computed
  stroke, fill, widths and dashes written onto each shape, because they
  come from `map.css` classes. Fully see-through "hit" lines are dropped.
- HTML (marker pins, names, the north arrow, the copyright line) becomes
  `<rect>` for backgrounds and borders and `<text>` for text and for
  icon-font glyphs (`::before` content).

Every element is placed the same way (`placement()`): its middle is the
middle of its box on the screen whatever it is turned by, and the turn and
scale come from the CSS transforms of it and its parents. That covers
turned maps, turned tiles, half zoom steps and diamond markers alike.
Colors pass through a one-pixel canvas, which turns `color-mix()` and
friends into `#rrggbb` plus opacity. The `@font-face` rules for the fonts
the text uses are put into the file, since a picture drawn from an SVG
can't use the page's fonts, and the icons need theirs.

PNG draws the SVG onto a canvas at twice the size. PDF is written by hand
(`pdfBlob()`): one page holding the PNG's pixels as a FlateDecode image,
compressed with the browser's `CompressionStream('deflate')`.

## The editor

The editor saves through NetBox's REST API with the user's session, so
permissions, validation and change logging are exactly NetBox's. NetBox's
CSRF cookie is HttpOnly, so the token comes in the page data.

- Dragging a marker, overlay corner or overlay middle sends a `PATCH` on
  drag end.
- Drawing collects clicks and sends a `POST` to `shapes/` when finished,
  then reloads the page. A double-click adds its point twice; repeats are
  dropped. While a tool is on, the map gets `nbm-tool-on`, which lets
  clicks pass through existing shapes (their popups would stop the click).
- **Reshaping** (`startReshape()`): a handle per point, a smaller one per
  segment middle that adds a point when dragged, right-click to remove a
  point. Each change is a `PATCH` of `points` (or `radius`).
- Shapes have no add form: they are drawn on the map. Their edit form has
  no points field, and shows the radius only for circles.
- **Right-click menu** (`startContextMenu()`): devices, racks and maps are
  searched through NetBox's REST API (`viewer.SEARCHABLE`, limited to the
  map's scope with the matching `*_id` filter), labels are typed in place.
  The search or label form has **Back** to the first choice.
  The marker is created with a `POST`, then drawn from
  `markers/<id>/data/` (`MarkerDataView`), which returns the same data as
  the page, so the new marker has its status color without a reload.
- **Add Marker** sends the user to the normal marker form with `map`, `x`
  and `y` filled in (NetBox fills form fields from the query string), so
  picking any object type works the same as everywhere else in NetBox.

### Discard

The editor saves every change straight away, so Discard can't just drop
unsaved work. Instead (`edit_session.py`):

- **Edit Map** links to `?edit=start`. `MapView.get()` serializes the map's
  markers, shapes and overlays (Django's JSON serializer) and the map's
  editor fields (start view, rotation, layer offsets) into the user's
  session, then redirects to `?edit=1`, so a reload keeps the copy. A page
  opened straight at `?edit=1` with no copy starts one. The session is
  NetBox's own storage: no table or migration is added.
- **Done** and **Discard** post to `maps/<id>/edit-end/`
  (`MapEditEndView`). Done drops the copy; Discard puts it back.
- Only parts this user created, changed or deleted after the copy was made
  are touched, found in NetBox's change log (`ObjectChange` by user, type,
  ID and time). Parts added are deleted, parts deleted are saved again
  with their old ID, changed parts get their old fields back. All through
  normal saves, so the change log records the discard and the usual
  signals run. Markers go back before shapes: a marker that moves back
  drags attached lines along, and the lines' own copies then win.
- Each step checks the user's permission on that object. Each part is saved
  in its own savepoint (`_put_back()`), so one that clashes with someone
  else's change (the same object placed again) doesn't stop the rest.
  Anything skipped is counted and reported as a warning.
- Overlay files are deleted with their overlay or when replaced
  (`signals.py`). An overlay whose old file is gone keeps its current
  image, or isn't brought back if it was deleted.
- `map.js` sets `savedChanges` on any non-GET API call, and the server
  marks the button `data-nbm-changed` when the change log shows changes
  from earlier pages of the same edit session. Either one makes Discard
  ask before going ahead.
- The question is a NetBox-style dialog (`askFirst()`), also used for
  deleting a shape. NetBox doesn't share Bootstrap's scripts with plugins,
  so it is opened by clicking a hidden button with `data-bs-*` attributes.

## Colors

No fixed colors: `map.css` and `map.js` use NetBox's `--tblr-*` variables
without a fallback value, so check that a variable exists before using it.
The default device health colors are names that `health.py` turns into those
variables. Two exceptions, checked by `ColorTests`:

- The default color of a shape (`DEFAULT_COLOR` in `map.js`, and the
  field's default in `models.py`) is saved with each new shape, and a shape
  still in it counts as having no color of its own.
- `export.js` puts pictures on white. It reads the other colors from the
  page as the browser shows them.

## Addresses

NetBox's menu marks every item whose address the page's address starts
with. Maps are therefore at `maps/` and `maps/<id>/`, beside `markers/`,
`overlays/` and `shapes/`. The first addresses, `/plugins/map/` and
`/plugins/map/<id>/`, show the same pages. Links use the new ones, because
Django picks the last matching pattern in `urls.py`.

## Other pages

The map's own page lists its submaps, markers, overlays and shapes under
the map (`MapView`, `inc/part_panel.html`), each cut to `PANEL_ROWS` rows
with a count and a link to the full list filtered to the map. A map with
hundreds of markers otherwise rendered every row of every table.

`template_content.py` adds:

- `ShowOnMap.buttons()` on every object page (`models = None`). One query
  for the object's markers; a device or anything with `rack`, `location` or
  `site` falls back to those, in that order.
- `AssignedMaps.full_width_page()` on region, site group, site and location
  pages, and `RackMaps.right_page()` on rack pages, each a small read-only
  map.

## Tests

```bash
cd /opt/netbox/netbox
python manage.py test netbox_map
```

CI runs them on the newest supported NetBox for pull requests that change
code. Before a release, start the Test workflow by hand from the Actions tab:
it also tests NetBox 4.7.0. Lint with `ruff check .`
(settings in `pyproject.toml`).

## Translations

Python and templates use Django's `gettext` as usual. The scripts can't, so
`strings.py` lists every text they show (`gettext_noop`), and
`inc/map_assets.html` puts the translations into the page as JSON
(`nbm-strings`). `t('English text', {name: value})` in the scripts looks
them up, falling back to English. A test checks that every `t('...')` in
the scripts is listed in `strings.py`.
