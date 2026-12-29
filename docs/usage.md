# Using maps

Everything is under **Maps** in the navigation bar.

## Viewing a map

A map's page has two tabs. **Map** shows the map itself and its side
panel, at its start view or zoomed to fit everything on it. **Objects**
shows the map's details and lists its submaps, markers, overlays and
shapes, each with a link to the full list. Drag to move around and scroll
or use **+**/**−** to zoom. The button under them goes back to the start
view.

- Device markers are colored by their device role, and other markers by
  their object's status (the same colors as NetBox's status badges). A
  marker with a color of its own keeps it. A device's status is shown in
  the card that appears when the mouse rests on it. Each shows its
  name below it. Racks are square, links to other maps are diamonds, and
  everything else is round.
- Device markers show an icon for their device role: a camera, printer,
  switch, server, firewall, access point and so on. The icon is found from
  words in the role's name, so most roles need no setup. The role switches
  in the side panel show each role's icon. An administrator can set the
  icon of a role that is not recognized; see `role_icons` in
  [configuration](configuration.md#device-role-icons).
- Rest the mouse on a marker, or on a cable route, to see a card with the
  object's details and its description. Labels, lines, areas and circles
  with a description show it the same way. Move the mouse onto the card to
  click its links. A
  rack's card shows its front elevation next to its details and the
  devices in it. A cable's card is titled with both its ends (device and
  port), its label under them. Which details show is set in the
  [configuration](configuration.md).
- Markers close together are drawn smaller so they don't cover each
  other, and names move beside their marker when they would cover another
  name or marker. A name with no room is hidden until the mouse rests on
  its marker. Zoom in to see everything at full size.
- Click a marker for a link to its object. A diamond marker, or an area
  that opens a map, takes you to that map.
- Cable routes are thick lines in their own color when they have been
  given one, else the cable's color, else its status color.
- Lines that run between the same two markers or junctions are drawn side
  by side; more than eight are drawn as one thick bundle. Where more than
  four cable routes run together along the same way, they are combined
  into one pipe, and each cable shows again where it leaves the pipe.
  Resting the mouse on a trunk lists every cable on it and lights them up. Resting the mouse
  on them, or on a junction, lists the cables, bundles and circuits there
  and lights them up.
- On a turned map an arrow in the top-right corner points north.
- The download button under the zoom buttons saves the map as a file:
  **PNG image**, **SVG drawing** or **PDF document**. The file shows what
  is on the screen: the same view, background, images, shapes, markers and
  names, without open popups or editor handles. PNG and PDF have twice the
  screen's pixels; the PDF page is the size of the map on the screen. The
  SVG keeps shapes, markers and names as drawing elements, so they stay
  sharp and can be edited in a drawing program.
- Backgrounds are read from the tile server again when saving. A tile
  server that doesn't allow that (no CORS headers) leaves its part of the
  background out, and a message says how many pictures are missing.
  OpenStreetMap and Esri allow it.
- **↑ parent** in the card header goes up to the parent map.

### Side panel

The panel on the right of the map (the button in the map's top-right
corner shows or hides it) has:

- **Location:** the parent maps and the region, site or location the map
  is assigned to, as links.
- **Background:** on a world map, the background to show, such as
  Simple, Regular or Satellite. While editing, **Align** moves the background
  shown: drag the map until it lines up with the others, which are often a
  few meters apart. **Reset** puts it back. Saved for this map, for
  everyone.
- **Show:** switches to hide devices, racks, map links, labels, cables,
  wireless links, areas, lines, circles or images. When the devices on the
  map have more than one role, each role gets its own switch under
  **Devices**, so that only some roles are shown. Devices whose role you
  do not have permission to view are listed as **Other roles**.
  **Names** hides the names next to markers and areas; rest the mouse on
  a marker to see its name. The switches are remembered in the browser
  for each map. Until you change one, the map opens with its default
  view. **Reset to Default** goes back to it, and users who may change
  the map can make the current switches the default for everyone with
  **Save as Default**. The map form sets the same default under
  **Default View**, except for device roles. Map cards on other pages
  open with the same view.
- **Maps:** submaps and the maps this one links to.
- **Racks**, **Devices**, **Cables and circuits** and **Wireless links:**
  what is on the map. Cables show their label followed by both ends,
  wireless links their SSID followed by both ends.
  Click a name to zoom to it on the map, or the icon next to it to open its
  page. Long lists get a filter box.

The browser remembers the background, the switches and whether the panel
is open.

## Editing a map

**Edit Map** in the map's card header turns on the editor. **Done** turns
it off. Everything is saved as you go.

**Discard**, next to **Done**, puts the map back as it was when you clicked
**Edit Map** and turns the editor off. It asks first when you have changed
something. It undoes only your own changes: what other users changed on
the map meanwhile stays, unless they changed the same marker, shape or
image as you. An image you deleted while editing can't be brought back,
because its file is deleted with it.

| To | Do |
|---|---|
| Add a device, rack, map link or label | Right-click the spot, pick what to add, then pick it from the list (or type the label). The list first shows devices and racks in the map's region, site or location (or its parent map's), then those at that site without a location. Typing searches all of them, with the map's own listed first. When a device without a location is added, **Set Location** gives it the narrowest location the map knows for that spot. |
| Move a marker | Drag it. |
| Put a marker that has no position yet on the map | Click its name under **Not on the map yet**, then click the spot. |
| Add any other object | Right-click the spot and pick **Other object**, then choose it in the form. Saving brings you back to the editor. **Add Marker**, then a click on the spot, opens the same menu. |
| Draw a line or an area | **Line** or **Area**, click the points, then **Finish** or double-click the last point. A dashed line shows where the next click goes. **Undo** (or Backspace) removes the last point. |
| Draw straight across or up and down | A piece that is nearly straight across or up and down snaps to it, and an orange guide shows what it lines up with. Markers, junctions and areas near the point win over lining up. Hold Shift to always snap, Alt to never snap. This also works when moving a shape's points, where a point can line up with the point before it one way and the point after it the other way, for neat corners. |
| Draw a circle | **Circle**, click the center, then a point on the edge. |
| Draw a cable route | **Cable**, click the points along the route, **Finish**, then pick the cable, cable bundle or circuit it belongs to. Cables are listed by both ends (device and port) with their label, site and rack; type device, port, site or rack names to narrow the list, or pick a type of end (such as front ports or rear ports) under the search box. When the route starts and ends on markers (such as two racks), cables already running between them are listed first, marked **Suggested**. |
| Draw a wireless link | **Wireless**, click the device or rack marker at one end, then the one at the other end, **Finish**, then pick the wireless link. Links are listed by both ends (device and interface) with their SSID, site and rack. Links already running between the two markers are listed first, marked **Suggested**. The line is drawn dotted, in the link's status color, and stays straight as drawn: it does not join the lanes of cables between the same markers. |
| Add cables NetBox already has | **Suggest Cables** lists the cables between racks and devices on the map that have no line yet, grouped by the two markers they connect (a cable on a device with its own marker goes to that device, else to its rack). **Add** draws one as a straight line between the two markers, or along the path other lines between them take; **Add all** adds every cable of the pair. Cables of one cable bundle are offered as that bundle. Wireless links between the two markers are listed after the cables and always drawn straight. Click the pair's names to show both markers. The eye button hides a suggestion (or every suggestion of the pair) on this map for good; **Show hidden suggestions** at the bottom lists them to show one again. Cables on front ports (patch cords) are not suggested unless an administrator turns on `suggest_front_ports`. The page reloads when the list is closed. |
| Add a junction | **Junction**, then click the spot. A junction is a point lines run through, such as a manhole, cable well or pole. |
| Attach a line to something | While drawing a line or cable, click on a marker or junction (a ring shows it snaps), or on the edge of an area or circle. This works for every point, not just the ends: a cable drawn through a junction runs through it. Dragging a line's point onto one of these attaches it the same way. Attached points follow when the marker or junction moves. |
| Jump to a place (world maps) | Type a city, an address, or a latitude and longitude such as `48.85, 2.35` in the box at the top right, then Enter. When several places match, pick one from the list. |
| Move a shape's points | Click the shape, then **Edit points**. Drag a point to move it, drag a small midpoint to add one, right-click a point to remove it. Click the map when done. |
| Move or resize a circle | Click it, then **Move or resize**, and drag the middle or the edge. |
| Curve a line | Click it, then **Edit points**, and hold Ctrl (Cmd on a Mac) while dragging a point or midpoint: the whole line curves. Dragging a midpoint without Ctrl adds a sharp turn. **Curved** in the line's form switches curves on or off. Lines between the same two markers or junctions share one path, so the others follow. |
| Connect a line's end somewhere else | Click the line, then **Edit points**, and drag its end onto another marker or junction. Dropped elsewhere, the end comes loose. |
| Move a junction | Click it, then **Move**, and drag it. Lines through it follow. |
| Label a shape, change its color or level, make an area open another map, or change a line's cable | Click the shape, then **Label, color, link** (**Label, color, route** on a line). |
| Delete a shape | Click it, then **Delete**. |
| Move a label | Drag a marker's name, or an area's or circle's label, to where it reads best. A marker's name moves with the marker. |
| Change a choice in a pick list | **Back** at the top of a search goes back to the first choice (such as cable, cable bundle or circuit); a route already drawn is kept. |
| Set where the map opens | Move and zoom the map, then **Set Start View**. **Clear Start View** goes back to fitting everything. |
| Turn the map | Type the angle next to the turn icon. 90 puts north on the right. |
| Add an image | **Add Image**. On a world map, **Place in Current View** then puts it in the middle of what you see. |
| Move or stretch an image | Drag its round middle handle to move it, its square corner handles to stretch it. |
| Change an image's opacity | The slider next to its name. |

What a user can do follows their permissions: changing markers needs
`change` on Marker, drawing needs `add` on Shape, and so on.

Esc cancels the current tool.

## Maps on other pages

- **Show on Map** appears on the page of any object that is on a map. It
  opens the map zoomed in on the object. A device that isn't on a map
  itself is shown through its rack, location or site, in that order.
- A region, site group, site or location page shows the maps assigned to
  it.
- A rack page shows the maps the rack is on, with the rack marked.
- Scrolling over these small maps scrolls the page. Hold Ctrl (Cmd on a Mac)
  while scrolling to zoom the map.

## Maps

The maps page lists all maps as a table, or as a grid of cards with a
picture of each map (**List** and **Grid** at the top). NetBox remembers
each user's choice. Each picture shows the map as it opens: the same
place, zoom and turn, with its background, images, areas and circles.
Markers, lines, cables and labels are left out. The background is the one
you last picked on a map, or the first; vector backgrounds such as Simple
are not used in pictures, so those show the first tile background.

A map has a name and a **base layer**:

- **World map:** a real map of the world. Overlays, markers and shapes are
  placed by longitude and latitude.
- **Image only:** no world map. The overlay with the lowest weight is the
  background, and positions are pixels of that image.

Use *World map* when places on the map are far apart (a campus, a city, a
country) and *Image only* for a floor plan or a rack room.

**Parent** puts a map under another one: a floor under its building, a
building under its campus. The parent's page lists its submaps. To get
from the parent map to a submap by clicking, add the submap to the parent
as a marker.

**Assigned to** ties the map to a region, site group, site or location.
If that object is deleted, the map stays and is no longer assigned.

**Rotation** turns the map clockwise by that many degrees, for a building
or a floor plan that doesn't run north to south. 0 keeps north up.

The **start view** (position and zoom the map opens at) is set from the map
editor. Without one, the map opens fitted to everything on it.

## Overlays

An overlay is an image on the map: PNG, JPEG, GIF, WebP or SVG. SVG files
with scripts or embedded HTML are refused.

- **Opacity:** 100 is solid. Lower lets the map below show through, which
  helps when lining a floor plan up with a world map.
- **Weight:** overlays with a higher weight are drawn on top.
- **Corners:** where the image's left, bottom, right and top edges are on
  the map. Leave them empty to place the overlay later.

## Markers

A marker is one NetBox object at a point on the map, or a text label:

- **Object:** pick the type first (device, rack, site, location, map, ...)
  and then the object. A marker for another map opens that map.
- **Label:** shown instead of the object's name. A marker with no object
  needs one.
- **Description:** shown when the mouse rests on the marker. Empty: the
  object's own description.
- **Icon** and **Color:** optional. The icon is a
  [Material Design Icons](https://pictogrammers.com/library/mdi/) name
  without the `mdi-` prefix. Leave it blank to use the default icon; for
  a device, that is the icon of its role.
- **Position:** x and y. Leave them empty to place the marker later.

Devices can also show a small colored dot on their marker, telling how
fresh a value on the device is, such as when it last answered a
monitoring check. Rest the mouse on the dot to see the age. It is set up
by an administrator; see `device_health` in
[configuration](configuration.md#device-health).

Each object can be on a map once, and on any number of maps. When an object
is deleted from NetBox, its markers are removed from every map.

## Shapes

A shape is a **line**, an **area**, a **circle** or a **junction**, with an
optional label and a color. A junction is a point that lines run through,
such as a manhole, cable well or pole. Shapes are drawn and reshaped on the map itself; the shape's
form only changes its label, description, color, link and (for a circle) radius.
The description shows when the mouse rests on the shape; a cable route
with none shows its cable's.

A label on an area or circle is always shown, in its middle until it is
dragged elsewhere in the editor.

**Level** is below ground, ground or above ground. A line is dashed where it goes under an area or circle on a higher level: draw a
street as an area on *Above ground*, and cables crossing it are dashed
there. Higher areas are also drawn over lower ones.

**Ends** (lines only): a line's points can be attached to a marker or a
junction, and its first and last points also to an area or circle, by
clicking on it while drawing. Between two attached points, lines attached
to the same two things are drawn side by side instead of on top of each
other. This is only on the map: nothing is connected in NetBox.

Lines that run along the same way for part of their route, or so close
that they would cover each other on the screen, are also drawn side by
side there, and go back to their own place where they part. Each takes
the lane on the side it comes from or turns off to, so they don't cross,
and keeps it to its next corner; cables turning a corner together bend
side by side. Lines sharing lanes are drawn thinner. Cables only make
room for cables, wireless links for wireless links, and plain lines for
plain lines. This depends
on the zoom: lines apart when zoomed in can share a lane when zoomed out.
Nothing is saved; only the drawing changes.

**Route for** (lines only) ties the line to a cable, cable bundle,
circuit or wireless link. The line then shows that object's card and colors. When the
object is deleted from NetBox, the line stays as a plain line.

**Opens map** (areas, circles and junctions) makes the shape a link: clicking it opens that map, the same
as a map marker. Use it to make a building outline on a campus map lead to
the building's own map.

In the REST API, points are a list of `[x, y]` pairs: at least two for a
line, three for an area, and one for a circle (its center) or a junction.
`ends` is `{"start": {"marker": 1}, "end": {"shape": 2}, "via": [{"point": 1, "shape": 3}]}`,
where `via` lists points in between by their index. A circle's
radius is in meters on a world map and in pixels on an image-only map.

## Positions

Everything on a map uses the same x/y numbers:

| Base layer | x | y |
|---|---|---|
| World map | longitude, in degrees | latitude, in degrees |
| Image only | pixels from the left edge | pixels from the bottom edge |

## REST API

Everything is available under `/api/plugins/map/`: `maps/`, `overlays/`,
`markers/` and `shapes/`. Overlay images are uploaded as
`multipart/form-data`, with the map's ID in `map`:

```bash
curl -H "Authorization: Bearer $TOKEN" -F map=1 -F name="Floor plan" -F image=@plan.png \
  https://netbox.example.com/api/plugins/map/overlays/
```

An overlay's `image_url` is the address that checks the user's permission to
view it. A marker's object is given as `object_type` (such as
`dcim.rack`) and `object_id`.
`maps/<id>/cable-suggestions/` lists the cables and wireless links between
racks and devices on a map that have no line on it yet (read only; with
`?hidden=true`, the ones hidden on the map). `POST
maps/<id>/cable-suggestions/hide/` with `{"routes": [{"type": "dcim.cable",
"id": 12}], "hidden": true}` hides them (`false` shows them again).
