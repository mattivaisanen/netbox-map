/*
 * Draws a map with Leaflet and, on the map's own page, lets users edit it.
 *
 * NetBoxMap.render(element, data, options) draws one map. `data` comes from
 * viewer.py. Positions arrive as x/y and Leaflet wants [y, x], so every
 * conversion goes through toLatLng() and fromLatLng().
 *
 * Editing (options.edit) saves straight to NetBox's REST API with the
 * user's session: dragging a marker, drawing a shape, moving or stretching
 * an overlay. Anything bigger (labels, colors, objects) goes through the
 * normal NetBox forms.
 */
(function () {
  'use strict';

  // Text shown to users. Django translates it (strings.py) and the page
  // passes it in the "nbm-strings" element; English is used for anything
  // missing. {name} in a text is replaced from `values`.
  var STRINGS = (function () {
    var element = document.getElementById('nbm-strings');
    try { return element ? JSON.parse(element.textContent) : {}; } catch (error) { return {}; }
  }());
  function t(text, values) {
    var out = STRINGS[text] || text;
    Object.keys(values || {}).forEach(function (key) { out = out.split('{' + key + '}').join(values[key]); });
    return out;
  }

  // How far a world map zooms in, beyond the tile server's own levels.
  var MAX_ZOOM = 22;

  // This file's address: MapLibre (for vector backgrounds) is loaded from
  // beside it, only when such a background is first shown.
  var SCRIPT_URL = document.currentScript ? document.currentScript.src : '';

  function toLatLng(x, y) { return L.latLng(y, x); }
  function fromLatLng(latlng) { return { x: latlng.lng, y: latlng.lat }; }

  // Text made safe to put in HTML, both between tags and inside quoted attributes.
  function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Set by render() from the page's data; NetBox's CSRF cookie can't be read from JavaScript.
  var csrfToken = '';
  // The `default_colors` setting, {kind: '#rrggbb'}; also set by render().
  var defaultColors = {};

  // True once this page has saved a change; Discard then asks first.
  var savedChanges = false;

  // One REST API call with the user's session. Resolves with the JSON
  // answer, rejects with NetBox's error text.
  function api(method, url, body) {
    if (method !== 'GET') { savedChanges = true; }
    return fetch(url, {
      method: method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRFToken': csrfToken },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (response) {
      if (response.status === 204) { return null; }
      return response.json().then(function (json) {
        if (!response.ok) { throw new Error(JSON.stringify(json)); }
        return json;
      });
    });
  }

  function failed(error) {
    window.alert(t('The changes could not be saved: {error}', { error: error.message }));
  }

  // A marker's fill color, or null to use its status color (a class).
  // In order: the marker's own color, then a device's role color, then the
  // default color for its kind of object (setting). The role comes before
  // the setting so that devices read by role (switch, printer, ...).
  function markerColor(marker) {
    var kind = { device: 'device', rack: 'rack', other: 'object' }[markerCategory(marker)];
    return marker.color || (marker.role && marker.role.color) || defaultColors[kind] || null;
  }

  // The icon color that reads on a pin of this fill: dark on light fills
  // (yellow, light gray), white on the rest. Same rule and threshold as
  // NetBox's own foreground_color(), so pins match its colored labels.
  function iconColorOn(fill) {
    var hex = String(fill || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(hex)) { return 'var(--tblr-white)'; }
    var r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? 'var(--tblr-dark)' : 'var(--tblr-white)';
  }

  // A round pin with an icon, in markerColor(), else the object's status color.
  function markerIcon(marker, highlighted) {
    var color = markerColor(marker);
    var classes = 'nbm-pin';
    if (!color) { classes += ' text-bg-' + (marker.status || 'primary'); }
    if (marker.map_link) { classes += ' nbm-pin-link'; }
    if (marker.square) { classes += ' nbm-pin-square'; }
    if (highlighted) { classes += ' nbm-pin-highlight'; }
    var style = color ? ' style="background-color:' + escapeHtml(color) + ';color:' + iconColorOn(color) + '"' : '';
    // Device health (setting device_health): a small dot on the pin's corner,
    // beside the pin rather than in it, so turned pins don't turn it.
    var dot = marker.health
      ? '<span class="nbm-health" style="background-color:' + escapeHtml(marker.health.color) + '"' +
        (marker.health.title ? ' title="' + escapeHtml(marker.health.title) + '"' : '') + '></span>'
      : '';
    return L.divIcon({
      className: 'nbm-marker',
      // The outer span is what crowding shrinks (applyScale), pin and dot together.
      html: '<span class="nbm-scale"><span class="' + classes + '"' + style + '><i class="mdi mdi-' + escapeHtml(marker.icon) +
        '"></i></span>' + dot + '</span>',
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      tooltipAnchor: [0, 13],
      popupAnchor: [0, -15],
    });
  }

  // A small square drag handle, for overlay corners.
  function handleIcon(kind) {
    return L.divIcon({ className: 'nbm-handle nbm-handle-' + kind, iconSize: [14, 14], iconAnchor: [7, 7] });
  }

  // `moved`: the marker's name was dragged away from below it, so the
  // editor offers to put it back (startEditor() handles the link).
  // `edit` and `remove`: the editor is open and the user may change or
  // delete markers. `moved`: the marker's name was dragged away.
  function markerPopup(marker, edit, remove, moved) {
    var html = '<strong>' + escapeHtml(marker.label) + '</strong>';
    if (marker.type) { html += '<br><span class="text-secondary">' + escapeHtml(marker.type) + '</span>'; }
    var links = [];
    if (marker.url) { links.push('<a href="' + marker.url + '">' + (marker.map_link ? t('Open map') : t('Open')) + '</a>'); }
    if (edit) { links.push('<a href="' + marker.edit_url + '">' + t('Edit') + '</a>'); }
    // Takes the marker off this map only; the NetBox object stays.
    if (remove) { links.push('<a href="#" data-nbm-delete-marker="' + marker.id + '">' + t('Delete') + '</a>'); }
    if (edit && moved) { links.push('<a href="#" data-nbm-reset-label="m' + marker.id + '">' + t('Reset label position') + '</a>'); }
    if (links.length) { html += '<br>' + links.join(' · '); }
    return html;
  }

  // Draws one marker and remembers it in state.markers. Returns the layer,
  // or nothing for a marker without a position.
  function addMarker(state, marker, edit) {
    var data = state.data;
    if (marker.x == null || marker.y == null) { return null; }
    var highlighted = data.highlight === marker.id;
    var layer = L.marker(toLatLng(marker.x, marker.y), {
      icon: markerIcon(marker, highlighted),
      draggable: edit && data.can.change_marker,
      zIndexOffset: highlighted ? 1000 : 0,
      // The browser's own tooltip, for markers without a card (see below).
      title: state.embedded || marker.object || marker.description ? '' : marker.label,
    }).addTo(state.map);
    layer.nbmLabel = marker.label;
    layer.nbmData = marker;
    if (marker.map_link && marker.url && !edit) {
      layer.on('click', function () { window.location.href = marker.url; });
    } else {
      // Built each time it opens: whether the name was moved can change while editing.
      layer.bindPopup(function () {
        return markerPopup(marker, edit && data.can.change_marker, edit && data.can.delete_marker,
          !!(layer.nbmLabelMoved && layer.nbmLabelMoved()));
      });
    }
    // Lines attached to the marker follow it (NetBox saves the same when the marker is saved).
    layer.on('drag', function () { followAnchor(state, 'm' + marker.id, layer.getLatLng()); });
    layer.on('dragend', function () {
      api('PATCH', data.api.markers + marker.id + '/', fromLatLng(layer.getLatLng())).catch(failed);
      declutterSoon(state);
    });
    // Shown again (sidebar switches) with a new element: give it its size back,
    // and look again at what is crowded.
    layer.on('add', function () { applyScale(layer); declutterSoon(state); });
    layer.on('remove', function () { declutterSoon(state); });
    // Objects show their card (with the description), labels their
    // description, if they have one.
    var url = marker.object && cardUrl(state, 'marker', marker.id);
    if (url) {
      hoverCard(state, layer, function () { return { key: url, url: url }; });
    } else if (marker.description) {
      var html = listCard(marker.label, null, marker.description);
      hoverCard(state, layer, function () { return { key: 'own', html: html }; });
    }
    state.markers[marker.id] = layer;
    state.bounds.extend(layer.getLatLng());
    if (state.ready) { addLabel(state, layer); declutterSoon(state); }
    return layer;
  }

  // The card shown when the mouse rests on a marker with an object, a
  // cable route, a bundle or a junction. `content(event)` says what it shows:
  // {key, url} for a card NetBox renders (cards.py), {key, html} for one
  // built here, plus `highlight`, spans to light up meanwhile; or null for
  // none. A rendered card starts loading as soon as the mouse arrives and is
  // kept. The mouse can move onto the card to follow its links: it closes a
  // moment after the mouse leaves both.
  var HOVER_DELAY = 150;

  function hoverCard(state, layer, content) {
    // Maps in other objects' pages show no hover cards (see render()).
    if (state.embedded) { return; }
    var timer = null;
    var pending = null;
    function start(event) {
      // No card while a label is dragged or a right-click menu is open.
      if (state.labelDrag || state.map.getContainer().querySelector('.nbm-menu')) { return; }
      var what = content(event);
      if (!what || what.key === pending || (state.cardFor === layer && state.cardKey === what.key)) { return; }
      pending = what.key;
      if (what.url) { loadCard(state, what.url); }
      // Markers anchor the card at their point, lines where the mouse is.
      var anchor = layer.getLatLng ? layer.getLatLng() : event.latlng;
      clearTimeout(timer);
      timer = setTimeout(function () { pending = null; showCard(state, layer, what, anchor); }, HOVER_DELAY);
    }
    // In the editor a click starts work on the object (moving, reshaping),
    // and a right-click opens a menu, so the card stays away until the mouse
    // leaves the object.
    var quiet = false;
    layer.on('mouseover', function (event) { cancelHide(state); if (!quiet) { start(event); } });
    // Along a line, the part under the mouse (and so the card) can change.
    if (!layer.getLatLng) { layer.on('mousemove', function (event) { if (!quiet) { start(event); } }); }
    layer.on('mouseout', function () { quiet = false; clearTimeout(timer); pending = null; hideSoon(state); });
    layer.on('click dragstart contextmenu', function (event) {
      if (state.edit || event.type === 'contextmenu') { quiet = true; }
      clearTimeout(timer);
      pending = null;
      hideCard(state);
    });
  }

  function cardUrl(state, kind, id) {
    var base = state.data[kind + '_card_url'];
    return base ? base.replace('/0/', '/' + id + '/') : null;
  }

  // A rendered card's HTML (a promise), fetched once.
  function loadCard(state, url) {
    if (!state.cards[url]) {
      state.cards[url] = fetch(url, { credentials: 'same-origin' })
        .then(function (response) { return response.ok ? response.text() : ''; })
        .catch(function () { return ''; });
    }
    return state.cards[url];
  }

  function showCard(state, layer, what, anchor) {
    if (!state.card) {
      // In the editor a click or right-click on the map itself (adding a
      // point, opening the add menu) closes the card too.
      if (state.edit) { state.map.on('click contextmenu', function () { hideCard(state); }); }
      state.card = L.DomUtil.create('div', 'nbm-hover', state.map.getContainer());
      L.DomEvent.disableClickPropagation(state.card);
      L.DomEvent.disableScrollPropagation(state.card);
      L.DomEvent.on(state.card, 'mouseenter', function () { cancelHide(state); });
      L.DomEvent.on(state.card, 'mouseleave', function () { hideSoon(state); });
      state.map.on('movestart zoomstart', function () { hideCard(state); });
    }
    state.cardFor = layer;
    state.cardKey = what.key;
    function fill(html) {
      if (state.cardFor !== layer || state.cardKey !== what.key || !html) { return; }
      state.card.innerHTML = html;
      state.card.style.display = 'block';
      placeCard(state, anchor);
      if (what.highlight) { highlight(state, what.highlight); } else { unhighlight(state); }
      // A rack elevation changes the card's size once it has loaded.
      state.card.querySelectorAll('img').forEach(function (img) {
        img.addEventListener('load', function () { placeCard(state, anchor); });
      });
    }
    if (what.html) { fill(what.html); } else { loadCard(state, what.url).then(fill); }
  }

  // Beside the anchor point, on whichever side has room, and inside the map.
  function placeCard(state, anchor) {
    var card = state.card;
    var size = state.map.getSize();
    var point = state.map.latLngToContainerPoint(anchor);
    var left = point.x + 20;
    if (left + card.offsetWidth > size.x - 8) { left = point.x - 20 - card.offsetWidth; }
    var top = Math.min(point.y - 24, size.y - card.offsetHeight - 8);
    card.style.left = Math.max(8, left) + 'px';
    card.style.top = Math.max(8, top) + 'px';
  }

  function hideSoon(state) {
    cancelHide(state);
    state.cardHide = setTimeout(function () { hideCard(state); }, 300);
  }

  function cancelHide(state) { clearTimeout(state.cardHide); }

  function hideCard(state) {
    cancelHide(state);
    state.cardFor = null;
    state.cardKey = null;
    unhighlight(state);
    if (state.card) { state.card.style.display = 'none'; }
  }

  // A label on the map: a small marker of its own holding the text. Not a
  // Leaflet tooltip: tooltips measure their size each time the map zooms
  // or moves, which is slow with hundreds of names. Here CSS centers the
  // text (map.css), so nothing is measured. Only labels that can be
  // dragged take the mouse.
  function labelLayer(latlng, text, className, movable) {
    return L.marker(latlng, {
      icon: L.divIcon({
        className: 'nbm-label-anchor',
        html: '<span class="nbm-label ' + className + '">' + escapeHtml(text) + '</span>',
        iconSize: null,
      }),
      interactive: movable, keyboard: false, pane: 'nbmLabels',
    });
  }

  // Shows `label` while `layer` is on the map (the sidebar's switches hide
  // and show layers), and calls ready(element) for each new element:
  // Leaflet makes a new one each time the label is added again.
  function followLayer(state, layer, label, ready) {
    var element = null;
    function show() {
      label.addTo(state.map);
      if (element !== label.getElement()) {
        element = label.getElement();
        if (ready) { ready(element); }
      }
    }
    layer.on('add', show);
    layer.on('remove', function () { label.remove(); });
    if (state.map.hasLayer(layer)) { show(); }
  }

  // A marker's name, below it or moved from there (label_offset, in screen
  // pixels). In the editor the name can be dragged.
  function addLabel(state, layer) {
    var marker = layer.nbmData;
    var movable = !!(state.edit && state.data.can.change_marker);
    var label = labelLayer(layer.getLatLng(), layer.nbmLabel, 'nbm-marker-label', movable);
    // The name goes with the marker when it is dragged.
    layer.on('move', function (event) { label.setLatLng(event.latlng); });
    var offset = L.point(marker.label_offset || [0, 0]);
    // For declutter(): the label, and where it was moved to (null when not moved).
    layer.nbmLabelLayer = label;
    layer.nbmLabelMoved = function () { return offset.x || offset.y ? offset : null; };
    // Maps in other objects' pages show nothing on hover (see render()).
    if (!state.embedded) { peekLabel(layer, label); }
    var text = null;  // the label's text element, new each time it is shown
    function place(o) { if (text) { text.style.marginLeft = o.x + 'px'; text.style.marginTop = o.y + 'px'; } }
    // Puts the name back below its pin (the popup's "Reset label position").
    layer.nbmResetLabel = function () {
      offset = L.point(0, 0);
      place(offset);
      marker.label_offset = null;
      api('PATCH', state.data.api.markers + marker.id + '/', { label_offset: null }).catch(failed);
      declutterSoon(state);
    };
    followLayer(state, layer, label, function (element) {
      text = element.firstChild;
      place(offset);
      declutterSoon(state);
      if (!movable) { return; }
      var from = null;
      draggableLabel(state, element, {
        start: function () {
          // declutter may show the name above or beside its pin. The offset
          // counts from below the pin, so start from where it is seen.
          var seen = text.getBoundingClientRect();
          LABEL_PLACES.forEach(function (p) { L.DomUtil.removeClass(text, 'nbm-label-' + p.name); });
          L.DomUtil.removeClass(text, 'nbm-label-hidden');
          var below = text.getBoundingClientRect();
          offset = offset.add([seen.left - below.left, seen.top - below.top]);
          place(offset);
          from = offset;
        },
        move: function (dx, dy) { offset = from.add([dx, dy]); place(offset); },
        done: function () {
          marker.label_offset = [Math.round(offset.x), Math.round(offset.y)];
          api('PATCH', state.data.api.markers + marker.id + '/', { label_offset: marker.label_offset }).catch(failed);
          declutterSoon(state);
        },
      });
    });
  }

  // An area's or circle's label, always shown: in its middle, or where it
  // was dragged to (label_position, a point on the map). In the editor
  // the label can be dragged.
  function addAreaLabel(state, entry) {
    var shape = entry.data;
    var map = state.map;
    var movable = !!(state.edit && state.data.can.change_shape);
    var layer = entry.layer;
    var at = shape.label_position
      ? toLatLng(shape.label_position[0], shape.label_position[1])
      : (layer.getCenter ? layer.getCenter() : layer.getLatLng());
    var label = labelLayer(at, entry.label, 'nbm-area-label', movable);
    entry.labelLayer = label;
    // Puts the label back in the middle of its shape (the popup's "Reset label position").
    entry.resetLabel = function () {
      shape.label_position = null;
      label.setLatLng(layer.getCenter ? layer.getCenter() : layer.getLatLng());
      api('PATCH', state.data.api.shapes + shape.id + '/', { label_position: null }).catch(failed);
      declutterSoon(state);
    };
    followLayer(state, layer, label, function (element) {
      declutterSoon(state);
      if (!movable) { return; }
      var from = null;
      draggableLabel(state, element, {
        start: function () {
          // Starts from where it is seen: declutter may have moved the text off its point.
          var text = element.firstChild;
          from = map.latLngToContainerPoint(label.getLatLng()).add([0, parseFloat(text.style.marginTop) || 0]);
          text.style.marginTop = '0px';
        },
        move: function (dx, dy) { label.setLatLng(map.containerPointToLatLng(from.add([dx, dy]))); },
        done: function () {
          var position = fromLatLng(label.getLatLng());
          shape.label_position = [position.x, position.y];
          api('PATCH', state.data.api.shapes + shape.id + '/', { label_position: shape.label_position }).catch(failed);
          declutterSoon(state);
        },
      });
    });
  }

  //
  // Crowding: pins close together on the screen are drawn smaller, and
  // names that would cover another name or a pin move beside their pin or
  // are hidden until the mouse rests on the pin.
  //

  var PIN_SIZE = 30;     // .nbm-pin in map.css
  var PIN_GAP = 4;       // space wanted between two pins
  var MIN_SCALE = 0.5;   // pins never get smaller than half
  var LABEL_GAP = 4;     // between a pin's edge and its name (.nbm-label in map.css)

  // Gives a marker's element its crowding size: the box Leaflet sizes
  // (and the mouse hits) and the pin drawn in it. Leaflet resets the box
  // with each new icon, so this runs again after setIcon and on add.
  function applyScale(layer) {
    var element = layer.getElement();
    if (!element) { return; }
    var scale = layer.nbmScale || 1;
    var size = PIN_SIZE * scale;
    element.style.width = element.style.height = size + 'px';
    element.style.marginLeft = element.style.marginTop = -size / 2 + 'px';
    element.style.setProperty('--nbm-scale', scale);
  }

  // Boxes on the screen, in buckets, to find the ones that overlap quickly.
  function BoxGrid() { this.cells = {}; }
  BoxGrid.CELL = 64;
  BoxGrid.prototype.each = function (box, callback) {
    var c = BoxGrid.CELL;
    for (var x = Math.floor(box.x1 / c); x <= Math.floor(box.x2 / c); x++) {
      for (var y = Math.floor(box.y1 / c); y <= Math.floor(box.y2 / c); y++) {
        if (callback(x + ',' + y) === false) { return false; }
      }
    }
    return true;
  };
  BoxGrid.prototype.add = function (box) {
    var cells = this.cells;
    this.each(box, function (key) { (cells[key] = cells[key] || []).push(box); });
  };
  BoxGrid.prototype.free = function (box) {
    var cells = this.cells;
    return this.each(box, function (key) {
      return !(cells[key] || []).some(function (o) {
        return o.owner !== box.owner && box.x1 < o.x2 && o.x1 < box.x2 && box.y1 < o.y2 && o.y1 < box.y2;
      });
    });
  };

  // Where a marker's name can go, best first: below the pin (as it is by
  // default), above, right, left. `r` is half the pin's size, (w, h) the
  // name's size. Each gives the box around the pin's middle.
  var LABEL_PLACES = [
    { name: 'below', box: function (r, w, h) { return [-w / 2, r + LABEL_GAP, w / 2, r + LABEL_GAP + h]; } },
    { name: 'above', box: function (r, w, h) { return [-w / 2, -r - LABEL_GAP - h, w / 2, -r - LABEL_GAP]; } },
    { name: 'right', box: function (r, w, h) { return [r + LABEL_GAP, -h / 2, r + LABEL_GAP + w, h / 2]; } },
    { name: 'left', box: function (r, w, h) { return [-r - LABEL_GAP - w, -h / 2, -r - LABEL_GAP, h / 2]; } },
  ];

  function declutterSoon(state) {
    if (!state.ready || state.declutterPending) { return; }
    state.declutterPending = true;
    L.Util.requestAnimFrame(function () {
      state.declutterPending = false;
      declutter(state);
    });
  }

  function declutter(state) {
    var map = state.map;
    var selected = state.selected && state.selected.layer;
    var pins = [];
    Object.keys(state.markers).forEach(function (id) {
      var layer = state.markers[id];
      if (map.hasLayer(layer)) { pins.push({ layer: layer, at: map.latLngToLayerPoint(layer.getLatLng()) }); }
    });

    // 1. Pin sizes: each pin shrinks until it clears its nearest neighbour,
    // down to MIN_SCALE. In steps of 0.05, so small moves change nothing.
    var room = PIN_SIZE + PIN_GAP;
    var near = new BoxGrid();
    pins.forEach(function (pin) { near.add({ x1: pin.at.x, y1: pin.at.y, x2: pin.at.x, y2: pin.at.y, pin: pin }); });
    pins.forEach(function (pin) {
      var nearest = room;
      var area = { x1: pin.at.x - room, y1: pin.at.y - room, x2: pin.at.x + room, y2: pin.at.y + room };
      near.each(area, function (key) {
        (near.cells[key] || []).forEach(function (o) {
          if (o.pin !== pin) { nearest = Math.min(nearest, pin.at.distanceTo(o.pin.at)); }
        });
      });
      var scale = Math.max(MIN_SCALE, Math.floor(nearest / room * 20) / 20);
      // The picked marker stays full size, on top of the others.
      pin.scale = pin.layer === selected ? 1 : scale;
      if (pin.scale !== (pin.layer.nbmScale || 1)) {
        pin.layer.nbmScale = pin.scale;
        applyScale(pin.layer);
      }
    });

    // 2. Names. Pins and area labels stay where they are; marker names
    // find a free place around their pin.
    var taken = new BoxGrid();
    pins.forEach(function (pin) {
      var r = PIN_SIZE * pin.scale / 2;
      taken.add({ x1: pin.at.x - r, y1: pin.at.y - r, x2: pin.at.x + r, y2: pin.at.y + r, owner: pin.layer });
    });
    var labels = [];
    Object.keys(state.shapes).forEach(function (id) {
      var entry = state.shapes[id];
      if (entry.labelLayer && map.hasLayer(entry.labelLayer)) {
        labels.push({ label: entry.labelLayer, area: entry });
      }
    });
    pins.forEach(function (pin) {
      var label = pin.layer.nbmLabelLayer;
      if (label && map.hasLayer(label)) { labels.push({ label: label, pin: pin }); }
    });
    // Sizes are read all at once (one layout), and kept: a name doesn't change.
    labels.forEach(function (entry) {
      var text = entry.label.getElement().firstChild;
      entry.text = text;
      if (!entry.label.nbmSize || !entry.label.nbmSize.w) {
        entry.label.nbmSize = { w: text.offsetWidth, h: text.offsetHeight };
      }
    });
    // Area labels first, always shown; then the picked marker's name, names
    // moved by hand, and the names of the least crowded pins.
    function rank(entry) {
      if (entry.area) { return 0; }
      if (entry.pin.layer === selected) { return 1; }
      if (entry.pin.layer.nbmLabelMoved()) { return 2; }
      return 3 + (1 - entry.pin.scale);
    }
    labels.sort(function (a, b) { return rank(a) - rank(b); });
    labels.forEach(function (entry) {
      var size = entry.label.nbmSize;
      var at = map.latLngToLayerPoint(entry.label.getLatLng());
      function boxAt(b) { return { x1: at.x + b[0], y1: at.y + b[1], x2: at.x + b[2], y2: at.y + b[3], owner: entry.pin && entry.pin.layer }; }
      var place = null;
      var box = null;
      if (entry.area) {
        // In its middle; a label not placed by hand moves up or down,
        // inside its area, when pins are in the way. Always shown.
        var shift = 0;
        var middle = [-size.w / 2, -size.h / 2, size.w / 2, size.h / 2];
        if (!entry.area.data.label_position && entry.area.layer.getBounds) {
          var bounds = entry.area.layer.getBounds();
          var top = map.latLngToLayerPoint(bounds.getNorthWest()).y;
          var bottom = map.latLngToLayerPoint(bounds.getSouthEast()).y;
          var step = size.h + LABEL_GAP;
          [0, -1, 1, -2, 2, -3, 3].some(function (n) {
            var b = boxAt([middle[0], middle[1] + n * step, middle[2], middle[3] + n * step]);
            if (b.y1 < Math.min(top, bottom) || b.y2 > Math.max(top, bottom) || !taken.free(b)) { return false; }
            shift = n * step;
            return true;
          });
        }
        entry.text.style.marginTop = shift + 'px';
        box = boxAt([middle[0], middle[1] + shift, middle[2], middle[3] + shift]);
      } else {
        var r = PIN_SIZE * entry.pin.scale / 2;
        var moved = entry.pin.layer.nbmLabelMoved();
        entry.label.getElement().style.setProperty('--nbm-scale', entry.pin.scale);
        if (moved) {
          // Moved by hand: kept where it was put, below plus the offset.
          var b = LABEL_PLACES[0].box(r, size.w, size.h);
          box = boxAt([b[0] + moved.x, b[1] + moved.y, b[2] + moved.x, b[3] + moved.y]);
          place = 'below';
        } else {
          for (var i = 0; i < LABEL_PLACES.length && !place; i++) {
            var candidate = boxAt(LABEL_PLACES[i].box(r, size.w, size.h));
            if (taken.free(candidate)) { place = LABEL_PLACES[i].name; box = candidate; }
          }
        }
        LABEL_PLACES.forEach(function (p) { L.DomUtil.removeClass(entry.text, 'nbm-label-' + p.name); });
        L.DomUtil.addClass(entry.text, 'nbm-label-' + (place || 'below'));
        // No free place: hidden, shown while the mouse is on the pin (peekLabel).
        (place ? L.DomUtil.removeClass : L.DomUtil.addClass)(entry.text, 'nbm-label-hidden');
      }
      if (box) { taken.add(box); }
    });
  }

  // A name hidden by declutter is shown while the mouse is on its pin or
  // on the name itself (so it can still be dragged in the editor).
  function peekLabel(layer, label) {
    function text() { var element = label.getElement(); return element && element.firstChild; }
    function show() { if (text()) { L.DomUtil.addClass(text(), 'nbm-label-peek'); } }
    function hide() { if (text()) { L.DomUtil.removeClass(text(), 'nbm-label-peek'); } }
    layer.on('mouseover', show);
    layer.on('mouseout', function (event) {
      var to = event.originalEvent && event.originalEvent.relatedTarget;
      if (!(to && label.getElement() && label.getElement().contains(to))) { hide(); }
    });
    label.on('add', function () { L.DomEvent.on(label.getElement(), 'mouseleave', hide); });
  }

  // Lets a label's element be dragged with the mouse. handlers.start() is
  // called when a drag starts, move(dx, dy) while dragging, with the
  // distance in screen pixels, and done() when it is let go after moving.
  // Not while a drawing tool is in use.
  function draggableLabel(state, element, handlers) {
    L.DomUtil.addClass(element, 'nbm-label-move');
    element.title = t('Drag to move the label');
    var moved = false;
    L.DomEvent.on(element, 'mousedown', function (event) {
      if (state.tool || event.button !== 0) { return; }
      L.DomEvent.stop(event);
      var x = event.clientX;
      var y = event.clientY;
      moved = false;
      state.map.dragging.disable();
      function onMove(e) {
        var dx = e.clientX - x;
        var dy = e.clientY - y;
        // A small jitter is still a click.
        if (!moved && Math.abs(dx) + Math.abs(dy) < 3) { return; }
        if (!moved) { handlers.start(); state.labelDrag = true; hideCard(state); }
        moved = true;
        handlers.move(dx, dy);
      }
      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        state.map.dragging.enable();
        state.labelDrag = false;
        if (moved) { handlers.done(); }
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    // A click on the label is not a click on the map below it.
    L.DomEvent.disableClickPropagation(element);
  }

  // A button under + and − that brings the whole map back into view.
  function fitButton(fitAll, hasStartView) {
    var Control = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function () {
        var bar = L.DomUtil.create('div', 'leaflet-bar');
        var button = L.DomUtil.create('a', 'nbm-fit', bar);
        button.href = '#';
        var title = hasStartView ? t('Return to the start view') : t('Show the whole map');
        button.title = title;
        button.setAttribute('role', 'button');
        button.setAttribute('aria-label', title);
        button.innerHTML = '<i class="mdi mdi-fit-to-screen-outline"></i>';
        L.DomEvent.disableClickPropagation(button);
        L.DomEvent.on(button, 'click', function (event) { L.DomEvent.preventDefault(event); fitAll(); });
        return bar;
      },
    });
    return new Control();
  }

  //
  // Turned maps
  //
  // Leaflet always draws north up. A turned map gets a coordinate system
  // whose pixel space is the normal one rotated around its origin, so
  // everything Leaflet positions by pixels (markers, shapes, popups, mouse
  // clicks) lands in the right place without further help. Three things
  // assume pixels run straight across and are adjusted below: map tiles,
  // overlay images and circles.

  // Rotates a pixel point clockwise by the angle with sine `sin` and cosine `cos`.
  function turn(point, sin, cos) {
    return L.point(point.x * cos - point.y * sin, point.x * sin + point.y * cos);
  }

  // A copy of `base` (a Leaflet CRS) with its pixel space turned clockwise by `degrees`.
  function turnedCrs(base, degrees) {
    var rad = degrees * Math.PI / 180;
    var sin = Math.sin(rad);
    var cos = Math.cos(rad);
    var inner = base.transformation;
    var transformation = {
      _transform: function (point, scale) {
        var p = turn(inner._transform(point, scale), sin, cos);
        point.x = p.x;
        point.y = p.y;
        return point;
      },
      transform: function (point, scale) { return this._transform(point.clone(), scale); },
      untransform: function (point, scale) { return inner.untransform(turn(point, -sin, cos), scale); },
    };
    return L.Util.extend({}, base, { transformation: transformation, nbmSin: sin, nbmCos: cos, nbmDegrees: degrees });
  }

  // Background tiles. Each tile is drawn one pixel larger than it is, over
  // its neighbors: at half zoom steps and on scaled screens the browser
  // rounds tile edges, which otherwise leaves hairline gaps (a grid). A layer can also be moved a few
  // meters to line up with the other layers (setOffset).
  var MapTileLayer = L.TileLayer.extend({
    nbmOffset: null,   // [east, north] in meters

    // Moves the layer, including the tiles already shown.
    setOffset: function (offset) {
      this.nbmOffset = offset;
      if (!this._map || !this._tiles) { return this; }
      var self = this;
      Object.keys(this._tiles).forEach(function (key) {
        var tile = self._tiles[key];
        self._placeTile(tile.el, tile.coords);
      });
      this._update();
      return this;
    },

    // The offset in pixels at `zoom`, measured where the map was when first
    // needed (a few meters hardly change across a view).
    _shift: function (zoom) {
      var o = this.nbmOffset;
      if (!o || (!o[0] && !o[1]) || !this._map || zoom === undefined) { return L.point(0, 0); }
      var map = this._map;
      if (!this.nbmRef) { this.nbmRef = map.getCenter(); }
      var c = this.nbmRef;
      var to = L.latLng(c.lat + o[1] / 111320, c.lng + o[0] / (111320 * Math.cos(c.lat * Math.PI / 180)));
      return map.project(to, zoom).subtract(map.project(c, zoom));
    },

    // Tiles to load: the view, moved back by the offset.
    _getTiledPixelBounds: function (center) {
      var b = L.TileLayer.prototype._getTiledPixelBounds.call(this, center);
      var s = this._shift(this._tileZoom);
      return this._tileSpace(L.bounds(b.min.subtract(s), b.max.subtract(s)));
    },
    _tileSpace: function (bounds) { return bounds; },

    _getTilePos: function (coords) { return this._tilePos(coords).add(this._shift(coords.z)); },
    _tilePos: function (coords) { return L.TileLayer.prototype._getTilePos.call(this, coords); },
    _placeTile: function (el, coords) { L.DomUtil.setPosition(el, this._getTilePos(coords)); },

    _initTile: function (tile) {
      L.TileLayer.prototype._initTile.call(this, tile);
      var size = this.getTileSize();
      tile.style.width = (size.x + 1) + 'px';
      tile.style.height = (size.y + 1) + 'px';
      // Leaflet blends tiles with "plus-lighter", which turns the overlap
      // into a bright line; overlapping tiles need normal blending.
      tile.style.mixBlendMode = 'normal';
      // A layer's own look, such as 'grayscale(1)' for a plain map (setting).
      if (this.options.filter) { tile.style.filter = this.options.filter; }
    },
  });

  // Map tiles on a turned map. Leaflet works out which tiles to load and
  // where to put them in straight pixels; here the visible area is turned
  // back to straight pixels to pick the tiles, and each tile is placed at
  // its turned position and turned itself.
  var TurnedTileLayer = MapTileLayer.extend({
    _crs: function () { return this._map.options.crs; },
    _straight: function (point) { var c = this._crs(); return turn(point, -c.nbmSin, c.nbmCos); },
    _tileSpace: function (b) {
      var self = this;
      return L.bounds([b.min, b.max, b.getTopRight(), b.getBottomLeft()].map(function (p) { return self._straight(p); }));
    },
    _resetGrid: function () {
      L.TileLayer.prototype._resetGrid.call(this);
      // The world is 2^zoom tiles across in straight pixels.
      var count = Math.pow(2, this._tileZoom);
      this._globalTileRange = L.bounds([0, 0], [count - 1, count - 1]);
      this._wrapX = !this.options.noWrap && [0, count];
      this._wrapY = false;
    },
    _tilePos: function (coords) {
      var c = this._crs();
      return turn(coords.scaleBy(this.getTileSize()), c.nbmSin, c.nbmCos).subtract(this._level.origin);
    },
    _addTile: function (coords, container) {
      L.TileLayer.prototype._addTile.call(this, coords, container);
      this._placeTile(this._tiles[this._tileCoordsToKey(coords)].el, coords);
    },
    _placeTile: function (el, coords) {
      L.DomUtil.setPosition(el, this._getTilePos(coords));
      el.style.transformOrigin = '0 0';
      el.style.transform += ' rotate(' + this._crs().nbmDegrees + 'deg)';
    },
  });

  // Loads MapLibre GL (maplibre-gl.js and .css, served beside this file)
  // once. Resolves when window.maplibregl is ready.
  var maplibreLoading = null;
  function loadMaplibre() {
    if (window.maplibregl) { return Promise.resolve(); }
    if (!maplibreLoading) {
      maplibreLoading = new Promise(function (resolve, reject) {
        var css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = SCRIPT_URL.replace('/map.js', '/maplibre-gl.css');
        document.head.appendChild(css);
        var script = document.createElement('script');
        script.src = SCRIPT_URL.replace('/map.js', '/maplibre-gl.js');
        script.onload = function () { resolve(); };
        script.onerror = function () { maplibreLoading = null; reject(new Error('MapLibre did not load')); };
        document.head.appendChild(script);
      });
    }
    return maplibreLoading;
  }

  // A vector background (a `style` in base_layers), drawn by MapLibre GL
  // in a canvas the size of the map, kept in step with Leaflet's view.
  // Vector maps stay sharp at every zoom. Options: `style` (a MapLibre
  // style URL), `labels: false` to leave out all names, `filter` (CSS, as
  // for tiles), `rotation` (a turned map's angle) and the layer's offset
  // (setOffset, as for tiles).
  var VectorLayer = L.Layer.extend({
    options: { pane: 'tilePane' },
    nbmOffset: null,

    initialize: function (options) { L.Util.setOptions(this, options); },

    onAdd: function (map) {
      if (!this._container) {
        this._container = L.DomUtil.create('div', 'nbm-vector leaflet-zoom-animated');
        if (this.options.filter) { this._container.style.filter = this.options.filter; }
      }
      this.getPane().appendChild(this._container);
      this._place();
      var self = this;
      loadMaplibre().then(function () { return self._loadStyle(); }).then(function (style) {
        if (self._map && !self._gl) { self._start(style); }
      }).catch(function (error) {
        // The rest of the map works without its background: say so quietly.
        if (window.console) { window.console.warn('Background did not load:', error); }
      });
    },

    onRemove: function () {
      if (this._gl) { this._gl.remove(); this._gl = null; }
      L.DomUtil.remove(this._container);
    },

    getEvents: function () {
      return { move: this._sync, zoomend: this._sync, viewreset: this._sync, resize: this._resize, zoomanim: this._animateZoom };
    },

    setOffset: function (offset) {
      this.nbmOffset = offset;
      this._sync();
      return this;
    },

    // The style, fetched once. Without labels, every text and icon layer
    // is left out (MapLibre draws names as "symbol" layers).
    _loadStyle: function () {
      var options = this.options;
      if (!this._style) {
        this._style = fetch(options.style, { referrerPolicy: 'strict-origin-when-cross-origin' })
          .then(function (response) {
            if (!response.ok) { throw new Error('Background style: ' + response.status); }
            return response.json();
          })
          .then(function (style) {
            if (options.labels === false) {
              style.layers = style.layers.filter(function (layer) { return layer.type !== 'symbol'; });
            }
            return style;
          });
      }
      return this._style;
    },

    _start: function (style) {
      this._gl = new window.maplibregl.Map(L.Util.extend({
        container: this._container,
        style: style,
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
        maxZoom: 24,
        // Keeps the drawn picture readable, so saving the map as a file
        // (export.js) gets the background too.
        canvasContextAttributes: { preserveDrawingBuffer: true },
        // Leaflet can show the poles' edges; MapLibre would refuse to.
        renderWorldCopies: true,
      }, this._view()));
      if (this._gl.setTransformConstrain) {
        this._gl.setTransformConstrain(function (center, zoom) { return { center: center, zoom: zoom }; });
      }
    },

    // Where MapLibre should look: Leaflet's center, moved back by the
    // layer's offset; MapLibre's zoom is one less (512-pixel tiles); a
    // turned map turns it the other way round (bearing is the direction
    // at the top).
    _view: function () {
      var map = this._map;
      var center = map.getCenter();
      var o = this.nbmOffset;
      if (o && (o[0] || o[1])) {
        center = L.latLng(center.lat - o[1] / 111320, center.lng - o[0] / (111320 * Math.cos(center.lat * Math.PI / 180)));
      }
      return { center: [center.lng, center.lat], zoom: map.getZoom() - 1, bearing: -(this.options.rotation || 0) };
    },

    // The canvas covers the map's visible area.
    _place: function () {
      var size = this._map.getSize();
      this._container.style.width = size.x + 'px';
      this._container.style.height = size.y + 'px';
      L.DomUtil.setPosition(this._container, this._map.containerPointToLayerPoint([0, 0]));
    },

    _sync: function () {
      if (!this._map) { return; }
      this._place();
      if (this._gl) { this._gl.jumpTo(this._view()); }
    },

    _resize: function () {
      this._place();
      if (this._gl) { this._gl.resize(); this._gl.jumpTo(this._view()); }
    },

    // During Leaflet's zoom animation the drawn canvas is scaled like an
    // image, then drawn again at the new zoom (zoomend).
    _animateZoom: function (event) {
      var map = this._map;
      var corner = map.layerPointToLatLng(map.containerPointToLayerPoint([0, 0]));
      var offset = map._latLngToNewLayerPoint(corner, event.zoom, event.center);
      L.DomUtil.setTransform(this._container, offset, map.getZoomScale(event.zoom));
    },
  });

  // Lines, areas and circles of a map card on another object's page are
  // drawn on canvases instead of SVG. In some Chrome and Edge setups the
  // SVG layer over the background was painted solid black, hiding the
  // tiles or image under it (markers above it still showed).
  //
  // Colors given as CSS (var(--tblr-...), or a class with a color in
  // map.css) are read from the page when drawn, since a canvas only takes
  // plain colors.
  var CLASS_STROKES = {
    'nbm-select-casing': 'var(--tblr-dark)', 'nbm-select-dashes': 'var(--tblr-white)',
    'nbm-bundle': 'var(--tblr-gray-600)', 'nbm-route-gray': 'var(--tblr-gray-500)',
    'nbm-route-secondary': 'var(--tblr-gray-500)',
  };
  var CLASS_FILLS = { 'nbm-junction': 'var(--tblr-bg-surface)' };
  ['green', 'blue', 'red', 'orange', 'yellow', 'cyan', 'teal', 'purple'].forEach(function (name) {
    CLASS_STROKES['nbm-route-' + name] = 'var(--tblr-' + name + ')';
  });

  // The color a class in `className` gives, from `table`, or null.
  function classColor(className, table) {
    var names = (className || '').split(' ');
    for (var i = 0; i < names.length; i++) { if (table[names[i]]) { return table[names[i]]; } }
    return null;
  }

  // 'var(--name)' as the page's plain color; anything else as given.
  function plainColor(value, element) {
    var match = /^var\((--[\w-]+)\)$/.exec(value || '');
    if (!match) { return value; }
    return getComputedStyle(element).getPropertyValue(match[1]).trim() || value;
  }

  // One canvas holds every pane's lines and shapes, so the mouse reaches
  // all of them (a canvas on top would catch it for the ones below). Each
  // is drawn in its pane's order: areas, lines, trunks, junctions.
  var CardCanvas = L.Canvas.extend({
    _paneLevel: function (layer) {
      var pane = this._map.getPane(layer.options.pane);
      return pane ? Number(pane.style.zIndex || getComputedStyle(pane).zIndex) || 0 : 0;
    },

    // Leaflet puts a new layer last; move it behind the first layer of a
    // higher pane.
    _initPath: function (layer) {
      L.Canvas.prototype._initPath.call(this, layer);
      var order = layer._order;
      var level = this._paneLevel(layer);
      var before = this._drawFirst;
      while (before && before !== order && this._paneLevel(before.layer) <= level) { before = before.next; }
      if (!before || before === order) { return; }
      // Unlink from the end ...
      this._drawLast = order.prev;
      this._drawLast.next = null;
      // ... and link in front of `before`.
      order.prev = before.prev;
      order.next = before;
      if (before.prev) { before.prev.next = order; } else { this._drawFirst = order; }
      before.prev = order;
    },

    // Draws with plain colors, then puts the layer's own options back.
    _fillStroke: function (ctx, layer) {
      var options = layer.options;
      var color = options.color;
      var fillColor = options.fillColor;
      var element = this._map.getContainer();
      options.color = plainColor(classColor(options.className, CLASS_STROKES) || color, element);
      options.fillColor = plainColor(classColor(options.className, CLASS_FILLS) || fillColor || color, element);
      L.Canvas.prototype._fillStroke.call(this, ctx, layer);
      options.color = color;
      options.fillColor = fillColor;
    },
  });

  // An overlay image on a turned map: placed by its top-left corner and
  // turned with the map. (Leaflet's own only moves and scales.)
  var TurnedImageOverlay = L.ImageOverlay.extend({
    _place: function (toPoint) {
      var b = this._bounds;
      var nw = toPoint(b.getNorthWest());
      var ne = toPoint(b.getNorthEast());
      var sw = toPoint(b.getSouthWest());
      var image = this._image;
      image.style.width = nw.distanceTo(ne) + 'px';
      image.style.height = nw.distanceTo(sw) + 'px';
      image.style.transformOrigin = '0 0';
      image.style.transform = 'translate3d(' + nw.x + 'px,' + nw.y + 'px,0) rotate(' +
        Math.atan2(ne.y - nw.y, ne.x - nw.x) + 'rad)';
    },
    _reset: function () {
      var map = this._map;
      this._place(function (latlng) { return map.latLngToLayerPoint(latlng); });
    },
    _animateZoom: function (e) {
      var map = this._map;
      this._place(function (latlng) { return map._latLngToNewLayerPoint(latlng, e.zoom, e.center); });
    },
  });

  // A circle keeps its size on a turned map: Leaflet measures the radius
  // straight across, which shrinks once the map is turned.
  var TurnedCircle = L.Circle.extend({
    _project: function () {
      L.Circle.prototype._project.call(this);
      var map = this._map;
      var edge = map.options.crs.distance === L.CRS.Earth.distance
        ? [this._latlng.lat + (this._mRadius / L.CRS.Earth.R) * 180 / Math.PI, this._latlng.lng]
        : [this._latlng.lat + this._mRadius, this._latlng.lng];
      this._radius = this._radiusY = this._point.distanceTo(map.latLngToLayerPoint(edge));
      this._updateBounds();
    },
  });

  // Leaflet sizes a fit from two corners of the area, which on a turned map
  // isn't the whole area: measure all four instead.
  function getBoundsZoom(bounds, inside, padding) {
    bounds = L.latLngBounds(bounds);
    padding = L.point(padding || [0, 0]);
    var map = this;
    var zoom = map.getZoom() || 0;
    var corners = [bounds.getNorthWest(), bounds.getNorthEast(), bounds.getSouthWest(), bounds.getSouthEast()];
    var area = L.bounds(corners.map(function (c) { return map.project(c, zoom); })).getSize();
    var size = map.getSize().subtract(padding);
    var scale = (inside ? Math.max : Math.min)(size.x / area.x, size.y / area.y);
    var snap = map.options.zoomSnap;
    zoom = map.getScaleZoom(scale, zoom);
    if (snap) {
      zoom = Math.round(zoom / (snap / 100)) * (snap / 100);
      zoom = inside ? Math.ceil(zoom / snap) * snap : Math.floor(zoom / snap) * snap;
    }
    return Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom));
  }

  // A small arrow that points north, shown on turned maps.
  function northArrow(degrees) {
    var Control = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        var bar = L.DomUtil.create('div', 'leaflet-bar nbm-north');
        bar.title = t('North');
        bar.innerHTML = '<i class="mdi mdi-arrow-up-bold" style="transform: rotate(' + degrees + 'deg)"></i>';
        return bar;
      },
    });
    return new Control();
  }

  //
  // Lines
  //
  // A line is drawn twice: a see-through "hit" line that takes the mouse
  // (popups, cards, editing), and what is seen, in solid and dashed pieces.
  // A piece is dashed where the line runs under an area or circle on a
  // higher level.
  //
  // A line can be attached to markers and junctions on its way ("anchors").
  // Between two anchors it runs in a "span". Lines that span the same two
  // anchors run side by side, each in its own lane; past BUNDLE_AT lines
  // they are drawn as one thick bundle. The mouse on such lines shows them
  // all as one bundle. Everything is worked out again whenever a line or an
  // area changes.

  // How close the sidebar zooms in on world maps: to a marker, and at most
  // to a line; and the margin it leaves around a line, as a share of the
  // map's size on each side.
  var FOCUS_ZOOM = 18;
  var FOCUS_LINE_ZOOM = 19;
  var FOCUS_MARGIN = 0.1;

  // Lanes are this many pixels apart (a side-by-side cable's width plus a gap).
  var LANE = 5;
  // Lines running side by side are drawn this much thinner than alone, so
  // a bunch of them stays tidy.
  var SHARED_WIDTH = 0.6;
  // More lines than this between the same two anchors are drawn as one bundle.
  var BUNDLE_AT = 8;

  // The see-through line. Its points are the line's own; when the line is
  // curved, the mouse is caught along the curve (nbmPath) instead.
  var HitLine = L.Polyline.extend({
    setLatLngs: function (latlngs) {
      L.Polyline.prototype.setLatLngs.call(this, latlngs);
      if (this.nbmRedraw) { this.nbmRedraw(); }
      return this;
    },
    _project: function () {
      var own = this._latlngs;
      if (this.nbmPath) { this._latlngs = this.nbmPath; }
      L.Polyline.prototype._project.call(this);
      this._latlngs = own;
    },
  });

  // Steps per curved piece of a line.
  var CURVE_STEPS = 12;

  // The path a line is drawn along: its points, with curves through its
  // smooth points (`data.smooth`). Returns {latlngs, index}, where index[i]
  // is where the line's point i is in latlngs. A curve is a cubic Hermite
  // piece per segment, worked out in zoom-0 pixels: through a smooth point
  // it keeps the direction from the point before to the point after
  // (Catmull-Rom); at a sharp point it heads straight for its neighbor, so
  // two sharp ends give a straight piece.
  function linePath(state, entry) {
    var latlngs = entry.layer.getLatLngs();
    var n = latlngs.length;
    var smooth = (entry.data.smooth || []).filter(function (i) { return i > 0 && i < n - 1; });
    if (!smooth.length) {
      return { latlngs: latlngs, index: latlngs.map(function (p, i) { return i; }) };
    }
    var map = state.map;
    var p = latlngs.map(function (ll) { return map.project(ll, 0); });
    function isSmooth(i) { return smooth.indexOf(i) >= 0; }
    function tangent(i, leaving) {
      if (isSmooth(i)) { return p[i + 1].subtract(p[i - 1]).multiplyBy(0.5); }
      return leaving ? p[i + 1].subtract(p[i]) : p[i].subtract(p[i - 1]);
    }
    var path = [latlngs[0]];
    var index = [0];
    for (var i = 0; i < n - 1; i++) {
      if (isSmooth(i) || isSmooth(i + 1)) {
        var a = p[i], b = p[i + 1], ta = tangent(i, true), tb = tangent(i + 1, false);
        for (var k = 1; k < CURVE_STEPS; k++) {
          var t = k / CURVE_STEPS, t2 = t * t, t3 = t2 * t;
          var h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
          path.push(map.unproject(L.point(
            h00 * a.x + h10 * ta.x + h01 * b.x + h11 * tb.x,
            h00 * a.y + h10 * ta.y + h01 * b.y + h11 * tb.y), 0));
        }
      }
      path.push(latlngs[i + 1]);
      index.push(path.length - 1);
    }
    return { latlngs: path, index: index };
  }

  // The drawn path of one span of a line.
  function spanPath(entry, span) {
    var path = entry.path;
    return path.latlngs.slice(path.index[span.from], path.index[span.to] + 1);
  }

  // A polyline drawn `offset` pixels to the left of its points.
  var OffsetLine = L.Polyline.extend({
    _project: function () {
      L.Polyline.prototype._project.call(this);
      var offset = this.options.offset || 0;
      if (!offset || !this._rings) { return; }
      this._rings = this._rings.map(function (ring) { return offsetRing(ring, offset); });
      if (this._pxBounds) {
        var pad = L.point(Math.abs(offset), Math.abs(offset));
        this._pxBounds = L.bounds(this._pxBounds.min.subtract(pad), this._pxBounds.max.add(pad));
      }
    },
  });

  // Moves each point of a pixel ring sideways by d. At a corner the point
  // moves along the average of both segments' normals, far enough that both
  // segments stay d away (capped on very sharp corners).
  function offsetRing(ring, d) {
    var n = ring.length;
    if (n < 2) { return ring; }
    var normals = [];
    for (var i = 0; i < n - 1; i++) {
      var dx = ring[i + 1].x - ring[i].x;
      var dy = ring[i + 1].y - ring[i].y;
      var length = Math.hypot(dx, dy) || 1;
      normals.push(L.point(-dy / length, dx / length));
    }
    return ring.map(function (point, i) {
      var a = normals[Math.max(0, i - 1)];
      var b = normals[Math.min(n - 2, i)];
      var mx = a.x + b.x;
      var my = a.y + b.y;
      var length = Math.hypot(mx, my);
      if (length < 1e-6) { mx = a.x; my = a.y; length = 1; }
      mx /= length;
      my /= length;
      var scale = d / Math.max(mx * a.x + my * a.y, 0.33);
      return L.point(point.x + mx * scale, point.y + my * scale);
    });
  }

  // Asks `question` in a NetBox-style dialog, and calls `run` when the user
  // agrees. `label` is the dialog's title and names the button that agrees.
  // NetBox keeps Bootstrap's scripts to itself, so the dialog is opened by
  // clicking a hidden button with Bootstrap's data-bs-* attributes.
  function askFirst(question, label, run) {
    // A second click while the dialog is open or still closing.
    if (document.getElementById('nbm-ask')) { return; }
    var box = document.createElement('div');
    box.className = 'modal fade';
    box.id = 'nbm-ask';
    box.tabIndex = -1;
    box.setAttribute('aria-labelledby', 'nbm-ask-title');
    box.innerHTML = '<div class="modal-dialog"><div class="modal-content">' +
      '<div class="modal-header"><h5 class="modal-title" id="nbm-ask-title"></h5></div>' +
      '<div class="modal-body"></div>' +
      '<div class="modal-footer">' +
      '<button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal"></button>' +
      '<button type="button" class="btn btn-danger" data-bs-dismiss="modal"></button>' +
      '</div></div></div>';
    box.querySelector('.modal-title').textContent = label;
    box.querySelector('.modal-body').textContent = question;
    box.querySelector('.btn-outline-secondary').textContent = t('Cancel');
    var agree = box.querySelector('.btn-danger');
    agree.textContent = label;
    agree.addEventListener('click', run);
    box.addEventListener('hidden.bs.modal', function () { box.remove(); });
    document.body.appendChild(box);

    var opener = document.createElement('button');
    opener.type = 'button';
    opener.hidden = true;
    opener.setAttribute('data-bs-toggle', 'modal');
    opener.setAttribute('data-bs-target', '#nbm-ask');
    document.body.appendChild(opener);
    opener.click();
    opener.remove();
  }

  // The color a new shape gets. A shape still in it is drawn in the default
  // color for its kind when one is set, and a cable route in its cable's
  // color, until it is given a color of its own.
  var DEFAULT_COLOR = '#2196f3';

  function hasOwnColor(shape) { return !!shape.color && shape.color.toLowerCase() !== DEFAULT_COLOR; }

  function shapeColor(shape) {
    return hasOwnColor(shape) ? shape.color : (defaultColors[shape.kind] || shape.color);
  }

  // Colors and width of a line. A cable route is drawn in its own color when
  // it has been given one, else its cable's color, else the default cable
  // color, else its status color (through a class); other lines in theirs.
  // A wireless link is the same with the default wireless color, and drawn
  // as a row of dots (`dots`) so it can't be taken for a cable.
  function lineStyle(shape) {
    var style = { color: shapeColor(shape), weight: 3, className: '' };
    if (shape.object) {
      style.weight = 5;
      var fallback = shape.wireless ? defaultColors.wireless : defaultColors.cable;
      if (shape.wireless) { style.dots = true; }
      if (hasOwnColor(shape)) { return style; }
      style.color = shape.route_color || fallback || 'var(--tblr-gray-500)';
      if (!shape.route_color && !fallback && shape.status) { style.className = 'nbm-route nbm-route-' + shape.status; }
    }
    return style;
  }

  // Dots for a wireless link `weight` pixels wide: round caps on dashes of
  // almost no length, two widths apart.
  function dots(weight) { return '0.1 ' + (weight * 2); }

  // Dashes for a line `weight` pixels wide: long enough not to look dotted.
  function dashes(weight) { return (weight * 3) + ' ' + (weight * 2); }

  function eachLine(state, callback) {
    Object.keys(state.shapes).forEach(function (id) {
      if (state.shapes[id].visual) { callback(state.shapes[id]); }
    });
  }

  // 'm<id>' for a marker, 's<id>' for a shape.
  function anchorKey(target) { return target.marker ? 'm' + target.marker : 's' + target.shape; }

  // A line's anchors in point order: [{index, key}].
  function anchorsOf(entry) {
    var ends = entry.data.ends || {};
    var last = entry.layer.getLatLngs().length - 1;
    var anchors = [];
    if (ends.start) { anchors.push({ index: 0, key: anchorKey(ends.start) }); }
    (ends.via || []).forEach(function (via) {
      if (via.point > 0 && via.point < last) { anchors.push({ index: via.point, key: anchorKey(via) }); }
    });
    if (ends.end && last > 0) { anchors.push({ index: last, key: anchorKey(ends.end) }); }
    return anchors.sort(function (a, b) { return a.index - b.index; });
  }

  // Splits every line into spans at its anchors, and gives lines spanning
  // the same two anchors a lane each: ..., -1, 0, 1, ... (half lanes for an
  // even count). Lines drawn the other way round take the other side, so
  // the lanes match.
  function assignLanes(state) {
    var groups = {};
    eachLine(state, function (entry) {
      var last = entry.layer.getLatLngs().length - 1;
      var keys = {};
      var cuts = [0, last];
      anchorsOf(entry).forEach(function (anchor) { keys[anchor.index] = anchor.key; cuts.push(anchor.index); });
      cuts = cuts.filter(function (c, i) { return cuts.indexOf(c) === i; }).sort(function (a, b) { return a - b; });
      entry.spans = [];
      entry.drawnPoints = last + 1;
      for (var i = 0; i < cuts.length - 1; i++) {
        var span = { from: cuts[i], to: cuts[i + 1], lane: 0, group: null };
        var a = keys[span.from];
        var b = keys[span.to];
        if (a && b && a !== b) {
          span.sign = a < b ? 1 : -1;
          span.group = a < b ? a + '|' + b : b + '|' + a;
          // Wireless links between the same two anchors take lanes beside
          // each other, not among the cables there ('a|b|wireless').
          if (entry.data.wireless) { span.group += '|wireless'; }
          (groups[span.group] = groups[span.group] || []).push({ entry: entry, span: span });
        }
        entry.spans.push(span);
      }
    });
    Object.keys(groups).forEach(function (key) {
      var members = groups[key].sort(function (x, y) { return x.entry.data.id - y.entry.data.id; });
      members.forEach(function (member, i) {
        member.span.lane = (i - (members.length - 1) / 2) * member.span.sign;
        member.span.bundled = members.length > BUNDLE_AT && !member.entry.data.wireless;
        member.span.leader = i === 0;
        member.span.shared = members.length > 1;
      });
    });
    state.groups = groups;
    sizeJunctions(state);
  }

  // A junction is about as wide as the lanes of the lines running through
  // it (their combined width), so it covers where they turn without
  // standing out much wider than them. A junction no line runs through yet
  // is drawn twice the smallest size, so it is easy to see and click.
  var JUNCTION_MIN = 3;        // radius in pixels
  var JUNCTION_ALONE = 6;      // radius in pixels, no lines running through
  function sizeJunctions(state) {
    Object.keys(state.shapes).forEach(function (id) {
      var entry = state.shapes[id];
      if (entry.data.kind !== 'junction') { return; }
      var widest = LANE;   // pixels
      var connected = false;
      Object.keys(state.groups).forEach(function (key) {
        if (key.split('|').indexOf('s' + id) < 0) { return; }
        connected = true;
        var count = state.groups[key].length;
        // A bundle is drawn two lanes wide, a trunk packed (TRUNK_AT).
        var pixels = count > BUNDLE_AT ? 2 * LANE : count > TRUNK_AT ? count * TRUNK_LANE + 5 : count * LANE;
        widest = Math.max(widest, pixels);
      });
      entry.layer.setRadius(connected ? Math.min(30, Math.max(JUNCTION_MIN, widest / 2)) : JUNCTION_ALONE);
    });
  }

  // Works out lanes and draws every line again.
  function relayout(state) {
    assignLanes(state);
    drawAllLines(state);
  }

  // Splits points of a line into pieces that are under a higher area or
  // circle and pieces that aren't. Worked out in pixels at zoom 0 (the same
  // for any view).
  function linePieces(state, entry, latlngs) {
    var map = state.map;
    function px(latlng) { return map.project(latlng, 0); }
    var covers = coversAbove(state, entry.data.level || 0);
    if (!covers.length || latlngs.length < 2) { return [{ latlngs: latlngs, under: false }]; }

    var pieces = [];
    var current = null;
    for (var i = 0; i < latlngs.length - 1; i++) {
      var a = px(latlngs[i]);
      var b = px(latlngs[i + 1]);
      var ts = [0, 1];
      var box = L.bounds(a, b);
      covers.forEach(function (cover) { if (box.intersects(cover.box)) { ts = ts.concat(crossings(a, b, cover)); } });
      ts.sort(function (x, y) { return x - y; });
      for (var j = 0; j < ts.length - 1; j++) {
        if (ts[j + 1] - ts[j] < 1e-9) { continue; }
        var middle = along(a, b, (ts[j] + ts[j + 1]) / 2);
        var under = covers.some(function (cover) { return cover.box.contains(middle) && inside(middle, cover); });
        var from = map.unproject(along(a, b, ts[j]), 0);
        var to = map.unproject(along(a, b, ts[j + 1]), 0);
        if (!current || current.under !== under) {
          current = { under: under, latlngs: [from] };
          pieces.push(current);
        }
        current.latlngs.push(to);
      }
    }
    return pieces;
  }

  // The areas and circles shown above `level`, in zoom-0 pixels, each with
  // its bounding box (to skip lines nowhere near it). Kept while all lines
  // are drawn (state.covers), as every line and span needs them.
  function coversAbove(state, level) {
    if (state.covers && state.covers[level]) { return state.covers[level]; }
    var map = state.map;
    function px(latlng) { return map.project(latlng, 0); }
    var covers = [];
    Object.keys(state.shapes).forEach(function (id) {
      var other = state.shapes[id];
      if ((other.data.level || 0) <= level || !map.hasLayer(other.layer)) { return; }
      if (other.data.kind === 'area') {
        var ring = other.layer.getLatLngs()[0].map(px);
        covers.push({ ring: ring, box: L.bounds(ring) });
      } else if (other.data.kind === 'circle') {
        var c = other.layer.getLatLng();
        var r = other.layer.getRadius();
        var edge = state.data.image_only ? L.latLng(c.lat + r, c.lng) : L.latLng(c.lat + r / 111320, c.lng);
        var center = px(c);
        var radius = center.distanceTo(px(edge));
        covers.push({ center: center, radius: radius, box: L.bounds(center.subtract([radius, radius]), center.add([radius, radius])) });
      }
    });
    if (state.covers) { state.covers[level] = covers; }
    return covers;
  }

  function along(a, b, t) { return L.point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t); }

  // Where (0..1 along a→b) the segment crosses an area's or circle's outline.
  function crossings(a, b, cover) {
    var ts = [];
    if (cover.ring) {
      var ring = cover.ring;
      for (var i = 0; i < ring.length; i++) {
        var c = ring[i];
        var d = ring[(i + 1) % ring.length];
        var rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
        var den = rx * sy - ry * sx;
        if (Math.abs(den) < 1e-12) { continue; }
        var t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
        var u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
        if (u >= 0 && u <= 1) { ts.push(t); }
      }
    } else {
      var dx = b.x - a.x, dy = b.y - a.y, fx = a.x - cover.center.x, fy = a.y - cover.center.y;
      var A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - cover.radius * cover.radius;
      var disc = B * B - 4 * A * C;
      if (A > 0 && disc > 0) {
        var root = Math.sqrt(disc);
        ts.push((-B - root) / (2 * A), (-B + root) / (2 * A));
      }
    }
    return ts.filter(function (t) { return t > 0 && t < 1; });
  }

  function inside(point, cover) {
    if (!cover.ring) { return point.distanceTo(cover.center) < cover.radius; }
    var ring = cover.ring;
    var result = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      if ((ring[i].y > point.y) !== (ring[j].y > point.y) &&
          point.x < (ring[j].x - ring[i].x) * (point.y - ring[i].y) / (ring[j].y - ring[i].y) + ring[i].x) {
        result = !result;
      }
    }
    return result;
  }

  // How one span of a line looks: its own style in its lane, or, when
  // bundled, the bundle's (drawn once, by the bundle's first line).
  function spanStyle(entry, span) {
    if (!span.bundled) {
      var style = lineStyle(entry.data);
      var shared = span.shifted || span.shared || span.alongside;
      if (shared) { style.weight = Math.max(2, Math.round(style.weight * SHARED_WIDTH)); }
      return L.Util.extend(style, { offset: span.laned ? 0 : span.lane * LANE });
    }
    return span.leader ? { color: 'var(--tblr-gray-600)', weight: 11, className: 'nbm-bundle', offset: 0 } : null;
  }

  //
  // Corridors: lines that run close together for part of their way, without
  // sharing the same two anchors, are moved apart there so they run side by
  // side, like lanes. Worked out in screen pixels at the current zoom (lines
  // that are apart when zoomed in can be on top of each other when zoomed
  // out) for what is in view and around it, so again after the map moves.
  //
  // Each span (or each group of lines between the same two anchors, taken
  // as one "track" as wide as its lanes) is cut where other tracks start
  // and stop running alongside it. Along each piece the tracks there are
  // ordered across the way (pieceOffset) and spread out
  // LANE px apart around where they are now. Where a line changes lane it
  // moves over in a gentle slant. Where more than TRUNK_AT cables run
  // side by side they are drawn on a trunk; past BUNDLE_AT plain lines
  // nothing is moved.
  //

  // Lines closer than this (pixels) and nearly parallel run side by side.
  var CORRIDOR_PIXELS = 7;
  // Nearly parallel: the sine of the angle between them is below this (about 11 degrees).
  var CORRIDOR_SINE = 0.2;
  // Shorter shared stretches than this (pixels) are left alone.
  var CORRIDOR_MIN = 6;
  // Size of the grid cells used to find segments near each other (pixels).
  var CORRIDOR_CELL = 64;
  // More cables than this side by side are drawn as one trunk: their lanes
  // packed close (TRUNK_LANE) on a grey band, so they look like one thick
  // cable, which each leaves from its own place in order. Past
  // TRUNK_MAX they run together down the middle of a TRUNK_WEIGHT band.
  var TRUNK_AT = 4;
  var TRUNK_MAX = 12;
  var TRUNK_WEIGHT = 11;
  // Lanes on a trunk are packed this close (pixels), so the trunk is
  // thinner than the cables side by side.
  var TRUNK_LANE = 1;

  function assignCorridors(state) {
    var map = state.map;
    var zoom = map.getZoom();
    var tracks = [];
    eachLine(state, function (entry) {
      // Hidden lines (switched off in the sidebar) take no lanes or trunks.
      var shown = map.hasLayer(entry.layer);
      (entry.spans || []).forEach(function (span) {
        span.shifted = null;
        span.alongside = false;
        span.laned = false;     // its lane is in span.shifted already
        // A group of lines between the same anchors is one track, led by its first line.
        if (!shown || (span.group && !span.leader)) { return; }
        tracks.push({
          entry: entry, span: span, latlngs: spanPath(entry, span),
          members: span.group ? state.groups[span.group] : [{ entry: entry, span: span }],
          width: span.bundled ? 2 : (span.group ? state.groups[span.group].length : 1),
          // Cable routes share lanes with cable routes, plain lines with
          // plain lines: a cable is not pushed aside by a road or an outline
          // drawn next to it. Wireless links go through the air: they keep
          // to their own straight way past cables, so only share with each other.
          route: entry.data.wireless ? 'wireless' : !!entry.data.object,
        });
      });
    });
    // Trunks (see TRUNK_AT) are drawn again from scratch.
    if (!state.trunks) { state.trunks = L.layerGroup().addTo(map); }
    state.trunks.clearLayers();
    var trunks = [];
    // No view yet: nothing to measure.
    if (typeof zoom !== 'number' || isNaN(zoom)) { return; }

    // Every segment of every track, filed under the grid cells it passes
    // through on screen and a screen around it.
    var grid = {};
    var view = map.getPixelBounds();
    var pad = view.getSize();
    view = L.bounds(view.min.subtract(pad), view.max.add(pad));
    tracks.forEach(function (track, ti) {
      track.points = track.latlngs.map(function (ll) { return map.project(ll, zoom); });
      track.segments = [];
      for (var i = 0; i < track.points.length - 1; i++) {
        var a = track.points[i];
        var b = track.points[i + 1];
        var length = a.distanceTo(b);
        var segment = length < 1 ? null : {
          track: ti, index: i, a: a, b: b, length: length, ux: (b.x - a.x) / length, uy: (b.y - a.y) / length, cuts: [0, 1], near: [],
        };
        track.segments.push(segment);
        if (segment) {
          segment.cells = cellsOf(segment, view);
          segment.cells.forEach(function (cell) { (grid[cell] = grid[cell] || []).push(segment); });
        }
      }
    });

    // Which other tracks run alongside each segment, and over which part of it.
    tracks.forEach(function (track) {
      track.segments.forEach(function (s) {
        if (!s) { return; }
        s.cells.forEach(function (cell) {
          grid[cell].forEach(function (u) {
            // Each pair once, though they share many cells.
            if (u.track === s.track || u.seenBy === s) { return; }
            u.seenBy = s;
            if (track.route !== tracks[u.track].route || sameLines(track, tracks[u.track])) { return; }
            var near = alongside(s, u);
            if (near) {
              s.near.push(near);
              s.cuts.push(near.from, near.to);
            }
          });
        });
      });
    });

    // Each segment cut into pieces where other tracks join or leave it,
    // each piece with its own lane.
    function lay(piece, ti, packed) {
      piece.with = [];
      var lane = pieceOffset(tracks, ti, piece.segment, (piece.from + piece.to) / 2, piece.with, packed);
      piece.offset = lane.offset;
      piece.trunk = lane.trunk;
      // So many that they run together down the trunk's middle.
      piece.together = !!lane.trunk && lane.trunk.width > TRUNK_MAX;
    }
    tracks.forEach(function (track, ti) {
      track.pieces = [];
      track.segments.forEach(function (s) {
        if (!s) { return; }
        var cuts = s.cuts.sort(function (x, y) { return x - y; }).filter(function (c, k, all) { return k === 0 || c !== all[k - 1]; });
        s.pieces = [];
        for (var k = 0; k < cuts.length - 1; k++) {
          var piece = { segment: s, from: cuts[k], to: cuts[k + 1] };
          lay(piece, ti, false);
          s.pieces.push(piece);
          track.pieces.push(piece);
        }
      });
    });

    // Cables that leave a trunk together stay packed on a trunk of their
    // own (however few), until they part: a piece next to a trunk piece
    // along the track, with only lines that were in that trunk beside it,
    // is a trunk too. Followed both ways along every track until nothing changes.
    for (var round = 0, changed = true; changed && round < 4; round++) {
      changed = false;
      tracks.forEach(function (track, ti) {
        if (track.route !== true) { return; }
        [1, -1].forEach(function (step) {
          var list = track.pieces;
          for (var k = step > 0 ? 1 : list.length - 2; k >= 0 && k < list.length; k += step) {
            var piece = list[k];
            var before = list[k - step];
            if (piece.trunk || !before.trunk || before.together) { continue; }
            if (!piece.with.length && track.width < 2) { continue; }
            if (!piece.with.every(function (other) { return before.with.indexOf(other) >= 0; })) { continue; }
            lay(piece, ti, true);
            changed = true;
          }
        });
      });
    }

    // Each track's path, moved over where it shares the way.
    tracks.forEach(function (track, ti) {
      // A line keeps one lane along a straight run (one segment, or several
      // in a row that go the same way): the one it has where the most lines
      // run beside it, as long as every other line beside it on this run is
      // one of those (they all keep theirs too, so they stay apart). Lines
      // leaving one by one then don't make the others shift over and back,
      // and a line running on alone keeps its lane to its next corner, which
      // takes up the change. Otherwise each piece has its own lane, with
      // slants in between. Trunk pieces (packed lanes) are left as they are.
      straightRuns(track.segments).forEach(function (run) {
        var pieces = [];
        run.forEach(function (s) { pieces = pieces.concat(s.pieces.filter(function (p) { return !p.trunk; })); });
        if (!pieces.length) { return; }
        var widest = pieces.reduce(function (best, p) { return p.with.length > best.with.length ? p : best; }, pieces[0]);
        var nested = widest.offset && pieces.every(function (p) {
          return p.with.every(function (other) { return widest.with.indexOf(other) >= 0; });
        });
        if (nested) { pieces.forEach(function (p) { p.offset = widest.offset; }); }
      });
      var moved = false;
      var points = [];
      var offsets = [];
      var spacing = [];    // per offset: how far apart its group's lanes are
      var trunk = null;
      var beside = false;
      track.segments.forEach(function (s) {
        if (!s) { return; }
        s.pieces.forEach(function (piece, k) {
          if (piece.offset) { moved = true; }
          if (piece.with.length) { beside = true; }
          // Inside a segment, a new point only where the offset changes.
          var apart = piece.together ? 0 : piece.trunk ? TRUNK_LANE : LANE;
          if (k === 0 || piece.offset !== offsets[offsets.length - 1] || apart !== spacing[spacing.length - 1]) {
            points.push(along(s.a, s.b, piece.from));
            offsets.push(piece.offset);
            spacing.push(apart);
          }
          // A trunk is drawn once, by the lowest track in it, under all the
          // lanes there, as one path along the pieces in a row it leads.
          if (piece.trunk && piece.with.every(function (other) { return other > ti; })) {
            var start = along(s.a, s.b, piece.from);
            var weight = piece.together ? TRUNK_WEIGHT : piece.trunk.width * TRUNK_LANE + 4;
            if (!trunk || !trunk.end.equals(start) || trunk.weight !== weight) {
              trunk = { points: [start], offsets: [], weight: weight, tracks: {} };
              trunks.push(trunk);
            } else if (k > 0 && trunk.offsets[trunk.offsets.length - 1] === piece.trunk.offset) {
              // Same place on the same segment: the path just goes on.
              trunk.points.pop();
              trunk.offsets.pop();
            }
            // Every track on it, for its card.
            trunk.tracks[ti] = true;
            piece.with.forEach(function (other) { trunk.tracks[other] = true; });
            trunk.end = along(s.a, s.b, piece.to);
            trunk.points.push(trunk.end);
            trunk.offsets.push(piece.trunk.offset);
          }
        });
      });
      // Beside others somewhere, even where it isn't moved: drawn thinner.
      if (beside) { track.members.forEach(function (member) { member.span.alongside = true; }); }
      var trunked = spacing.some(function (apart) { return apart !== LANE; });
      if (!moved && !trunked) { return; }
      points.push(track.points[track.points.length - 1]);
      // Lines in the track's group take the same path, reversed for lines
      // drawn the other way. Their own lanes go in too: packed on a trunk,
      // none where they run together down its middle.
      var first = track.latlngs[0];
      var last = track.latlngs[track.latlngs.length - 1];
      var paths = {};
      function pathFor(lane) {
        if (!paths[lane]) {
          paths[lane] = shiftedPoints(points, offsets.map(function (offset, i) {
            return offset + lane * spacing[i];
          })).map(function (p) { return map.unproject(p, zoom); });
        }
        return paths[lane];
      }
      track.members.forEach(function (member) {
        var own = member.entry === track.entry ? track.latlngs : spanPath(member.entry, member.span);
        if (own.length !== track.latlngs.length) { return; }
        // A bundle is drawn down the middle (spanStyle), without lanes.
        var lane = member.span.bundled ? 0 : member.span.lane;
        if (own[0].equals(first) && own[own.length - 1].equals(last)) {
          member.span.shifted = pathFor(lane);
        } else if (own[0].equals(last) && own[own.length - 1].equals(first)) {
          // Drawn the other way: its left is the track's right.
          member.span.shifted = pathFor(-lane).slice().reverse();
        } else {
          return;
        }
        member.span.laned = true;
      });
    });
    // One pipe drawn over the cables it holds, so they show only where they
    // leave it: in their color when they all share one, else light grey,
    // with a dark edge. All edges first, so where one trunk joins the next
    // no edge crosses the pipe.
    trunks.forEach(function (trunk) {
      trunk.latlngs = shiftedPoints(trunk.points, trunk.offsets).map(function (p) { return map.unproject(p, zoom); });
      L.polyline(trunk.latlngs, {
        color: 'var(--tblr-dark)', weight: trunk.weight + 2, className: 'nbm-trunk', interactive: false, pane: 'nbmTrunks',
      }).addTo(state.trunks);
    });
    trunks.forEach(function (trunk) {
      var members = [];
      Object.keys(trunk.tracks).forEach(function (ti) { members = members.concat(tracks[ti].members); });
      var colors = members.map(function (m) {
        var style = lineStyle(m.entry.data);
        return style.className || style.color;
      });
      var common = colors.every(function (c) { return c === colors[0]; }) && /^(#|var)/.test(colors[0]);
      var pipe = L.polyline(trunk.latlngs, {
        color: common ? colors[0] : 'var(--tblr-gray-300)', weight: trunk.weight, pane: 'nbmTrunks',
        // In the editor the lines under it must stay in reach of the mouse.
        interactive: !state.edit,
      }).addTo(state.trunks);
      // The mouse on a trunk lists every cable in it and lights them up.
      if (!state.edit) { hoverCard(state, pipe, function () { return trunkCard(members); }); }
    });
  }

  // The grid cells within CORRIDOR_PIXELS of the part of a segment inside
  // `view` (pixel bounds), so segments close enough to run side by side
  // share a cell. Parts out of view are left out: zoomed in, a long line is
  // millions of pixels long.
  function cellsOf(segment, view) {
    var cells = {};
    var part = L.LineUtil.clipSegment(segment.a, segment.b, view, false, false);
    if (!part) { return []; }
    var steps = Math.ceil(part[0].distanceTo(part[1]) / (CORRIDOR_CELL / 2)) || 1;
    for (var k = 0; k <= steps; k++) {
      var p = along(part[0], part[1], k / steps);
      var x0 = Math.floor((p.x - CORRIDOR_PIXELS) / CORRIDOR_CELL);
      var x1 = Math.floor((p.x + CORRIDOR_PIXELS) / CORRIDOR_CELL);
      var y0 = Math.floor((p.y - CORRIDOR_PIXELS) / CORRIDOR_CELL);
      var y1 = Math.floor((p.y + CORRIDOR_PIXELS) / CORRIDOR_CELL);
      for (var cx = x0; cx <= x1; cx++) {
        for (var cy = y0; cy <= y1; cy++) { cells[cx + ',' + cy] = true; }
      }
    }
    return Object.keys(cells);
  }

  // Whether two tracks hold the same line (a line that doubles back on itself).
  function sameLines(x, y) {
    return x.members.some(function (m) { return y.members.some(function (n) { return n.entry === m.entry; }); });
  }

  // Whether segment u runs alongside segment s: nearly parallel and within
  // CORRIDOR_PIXELS over the part they share. Returns {track, from, to,
  // side, same} or null: from and to are where along s (0 to 1) they share
  // the way, side how far u is to the left of s there (pixels), and same
  // whether they run the same way.
  function alongside(s, u) {
    var cross = s.ux * u.uy - s.uy * u.ux;
    if (Math.abs(cross) > CORRIDOR_SINE) { return null; }
    var ta = ((u.a.x - s.a.x) * s.ux + (u.a.y - s.a.y) * s.uy) / s.length;
    var tb = ((u.b.x - s.a.x) * s.ux + (u.b.y - s.a.y) * s.uy) / s.length;
    var from = Math.max(0, Math.min(ta, tb));
    var to = Math.min(1, Math.max(ta, tb));
    if ((to - from) * s.length < CORRIDOR_MIN) { return null; }
    // How far u's line is to the left of the point at t along s.
    function side(t) {
      var q = along(s.a, s.b, t);
      var k = (q.x - u.a.x) * u.ux + (q.y - u.a.y) * u.uy;
      var rx = u.a.x + u.ux * k - q.x;
      var ry = u.a.y + u.uy * k - q.y;
      return -s.uy * rx + s.ux * ry;
    }
    if (Math.abs(side(from)) > CORRIDOR_PIXELS || Math.abs(side(to)) > CORRIDOR_PIXELS) { return null; }
    return {
      track: u.track, index: u.index, from: from, to: to, side: side((from + to) / 2), same: s.ux * u.ux + s.uy * u.uy > 0,
    };
  }

  // How far (pixels, to the left) track ti moves at point t of its segment
  // s, to run beside the tracks alongside it there: {offset, trunk}, trunk
  // when so many cables run here that they run together in a trunk. The
  // tracks beside it there are added to `others`. `packed`: a trunk however
  // few run here (they came out of one together).
  //
  // The order across the way is chosen so lines don't cross where they part:
  // of two lines, the one that turns off to the left where they part takes
  // the lane on the left (partingSide). Lines with no side to prefer keep
  // the order they are drawn in, then the lower track keeps right.
  function pieceOffset(tracks, ti, s, t, others, packed) {
    var here = [{ track: ti, index: s.index, side: 0, same: true }];
    var taken = {};
    var width = tracks[ti].width;
    for (var i = 0; i < s.near.length; i++) {
      var near = s.near[i];
      if (near.from <= t && t <= near.to && !taken[near.track]) {
        taken[near.track] = true;
        here.push(near);
        width += tracks[near.track].width;
      }
    }
    if (here.length < 2) {
      // On its own, but a group of many cables between the same two
      // anchors: a trunk under their lanes all the same.
      var alone = tracks[ti];
      var many = alone.route === true && !alone.span.bundled && (width > TRUNK_AT || (packed && width > 1));
      return { offset: 0, trunk: many ? { offset: 0, width: width } : null };
    }
    here.forEach(function (h) { if (h.track !== ti) { others.push(h.track); } });
    var middle = here.reduce(function (sum, h) { return sum + h.side; }, 0) / here.length;
    var trunk = (width > TRUNK_AT || packed) && tracks[ti].route === true ? {
      offset: Math.abs(middle) < 1 ? 0 : Math.round(middle * 10) / 10, width: width,
    } : null;
    // Too many lines for lanes: plain lines stay as they are; cables run
    // together down the middle of a trunk.
    if (width > (trunk ? TRUNK_MAX : BUNDLE_AT)) { return { offset: trunk ? trunk.offset : 0, trunk: trunk }; }
    // Everything is measured across this segment's own way (to its left).
    var order = here.map(function (h) {
      return { track: h.track, index: h.index, same: h.same, across: h.side };
    });
    order.sort(function (x, y) {
      var parting = partingSide(tracks, x, y);
      if (parting) { return parting; }
      if (Math.abs(x.across - y.across) > 0.5) { return x.across - y.across; }
      // On top of each other all the way: the lower track keeps to the
      // right of its own way. Its own way, not this segment's, so a pair
      // keeps the same order all along, around every corner.
      var lowerFirst = x.track < y.track ? 1 : -1;
      var lower = x.track < y.track ? x : y;
      return lower.same ? -lowerFirst : lowerFirst;
    });
    var used = 0;
    var mine = 0;
    order.forEach(function (h) {
      var w = tracks[h.track].width;
      if (h.track === ti) { mine = middle + (used + w / 2 - width / 2) * (trunk ? TRUNK_LANE : LANE); }
      used += w;
    });
    // A move under a pixel isn't worth a bend.
    return { offset: Math.abs(mine) < 1 ? 0 : Math.round(mine * 10) / 10, trunk: trunk };
  }

  // A track's segments in runs that go the same way (null segments, too
  // short to measure, break a run).
  function straightRuns(segments) {
    var runs = [];
    var run = null;
    segments.forEach(function (s) {
      if (!s) { run = null; return; }
      var last = run && run[run.length - 1];
      if (last && Math.abs(last.ux * s.uy - last.uy * s.ux) < CORRIDOR_SINE && last.ux * s.ux + last.uy * s.uy > 0) {
        run.push(s);
      } else {
        run = [s];
        runs.push(run);
      }
    });
    return runs;
  }

  // Where two tracks part, which way each goes: +1 when x ends up on the
  // left of y (seen travelling along this segment's way), -1 on the right,
  // 0 for no preference. Both are followed from here, forwards and
  // backwards, around every corner they take together, to where one turns
  // off from the other; "left" is taken from the way they travel there.
  // Lanes ordered by this bend side by side around corners (the inner
  // line stays inner) and don't cross where lines part.
  function partingSide(tracks, x, y) {
    var score = 0;
    [1, -1].forEach(function (ahead) {
      var turnX = turnOff(tracks[x.track].points, x.index, x.same ? ahead : -ahead, tracks[y.track].points);
      var turnY = turnOff(tracks[y.track].points, y.index, y.same ? ahead : -ahead, tracks[x.track].points);
      // Going backwards, left and right swap.
      score += (turnX - turnY) * ahead;
    });
    return score > 0 ? 1 : score < 0 ? -1 : 0;
  }

  // Follows `points` from segment `index` in `step` (+1 along its points,
  // -1 back) while it stays by `other` (a polyline), and says which way it
  // turns where it leaves: +1 left, -1 right, 0 straight on (the other line
  // turned off instead) or never.
  function turnOff(points, index, step, other) {
    var limit = CORRIDOR_PIXELS * 1.5;
    var k = step > 0 ? index + 1 : index;   // the next point along
    var last = step > 0 ? points[index] : points[index + 1];
    var way = null;
    for (; k >= 0 && k < points.length; k += step) {
      var p = points[k];
      var dx = p.x - last.x;
      var dy = p.y - last.y;
      var length = Math.hypot(dx, dy);
      if (length < 1) { continue; }
      if (distanceToLine(p, other) > limit) {
        // Still beside the other line a little way along this piece: the
        // other line ends or turns off further on, not this one.
        var soon = Math.min(length, 3 * limit) / length;
        if (!way || distanceToLine(along(last, p, soon), other) <= limit) { return 0; }
        var turn = (way.x * dy - way.y * dx) / length;
        return Math.abs(turn) < 0.3 ? 0 : (turn > 0 ? 1 : -1);
      }
      way = L.point(dx / length, dy / length);
      last = p;
    }
    return 0;
  }

  // How far a pixel point is from a polyline.
  function distanceToLine(p, points) {
    var best = Infinity;
    for (var i = 0; i < points.length - 1; i++) {
      best = Math.min(best, L.LineUtil.pointToSegmentDistance(p, points[i], points[i + 1]));
    }
    return best;
  }

  // Half the length (pixels) of the slant where a line changes lane: long
  // enough to read as a gentle shift, not a bend. Longer for a bigger
  // shift (twice as long as the shift).
  var SLANT = 3 * LANE;

  // Pixel points moved sideways, each piece (points[i] to points[i + 1])
  // by its own offsets[i] to its left. Corners are mitred; where the offset
  // changes on a straight run the line slants over (SLANT).
  function shiftedPoints(points, offsets) {
    var out = [];
    var n = points.length;
    function direction(i) {
      var dx = points[i + 1].x - points[i].x;
      var dy = points[i + 1].y - points[i].y;
      var length = Math.hypot(dx, dy) || 1;
      return { nx: -dy / length, ny: dx / length, ux: dx / length, uy: dy / length, length: length };
    }
    function moved(v, dir, d, back) {
      return L.point(v.x + dir.nx * d + dir.ux * back, v.y + dir.ny * d + dir.uy * back);
    }
    for (var i = 0; i < n; i++) {
      var v = points[i];
      var before = i > 0 ? direction(i - 1) : null;
      var after = i < n - 1 ? direction(i) : null;
      var da = i > 0 ? offsets[i - 1] : 0;
      var db = i < n - 1 ? offsets[i] : 0;
      if (!before || !after) {
        out.push(before ? moved(v, before, da, 0) : moved(v, after, db, 0));
        continue;
      }
      var det = before.nx * after.ny - before.ny * after.nx;
      if (Math.abs(det) < 0.05) {
        if (da === db) {
          out.push(moved(v, before, da, 0));
        } else {
          // A short slant from one lane to the other around this point.
          var slant = Math.min(Math.max(SLANT, 2 * Math.abs(db - da)), before.length / 3, after.length / 3);
          out.push(moved(v, before, da, -slant));
          out.push(moved(v, after, db, slant));
        }
        continue;
      }
      // The corner where both moved pieces meet.
      var mx = (da * after.ny - db * before.ny) / det;
      var my = (before.nx * db - after.nx * da) / det;
      if (Math.hypot(mx, my) > 3 * Math.max(Math.abs(da), Math.abs(db), 1)) {
        // A very sharp turn: end one piece and start the next instead.
        out.push(moved(v, before, da, 0));
        out.push(moved(v, after, db, 0));
      } else {
        out.push(L.point(v.x + mx, v.y + my));
      }
    }
    return out;
  }

  // Draws (again) what is seen of one line. `ready`: its path and corridors
  // were just worked out (drawAllLines); otherwise its corridors are
  // dropped, as the line has just changed.
  function drawLine(state, entry, ready) {
    if (!ready) {
      entry.path = linePath(state, entry);
      (entry.spans || []).forEach(function (span) { span.shifted = null; span.laned = false; });
    }
    var curved = entry.path.latlngs.length !== entry.layer.getLatLngs().length;
    if (curved || entry.layer.nbmPath) {
      entry.layer.nbmPath = curved ? entry.path.latlngs : null;
      if (state.map.hasLayer(entry.layer)) { entry.layer.redraw(); }
    }
    entry.visual.clearLayers();
    // Areas above the line are looked up once for all its spans.
    var own = !state.covers;
    if (own) { state.covers = {}; }
    (entry.spans || []).forEach(function (span) {
      var style = spanStyle(entry, span);
      if (!style) { return; }
      linePieces(state, entry, span.shifted || spanPath(entry, span)).forEach(function (piece) {
        // Under a higher area: dashed. A wireless link stays dotted, fainter.
        var dash = style.dots ? dots(style.weight) : (piece.under ? dashes(style.weight) : null);
        new OffsetLine(piece.latlngs, L.Util.extend({}, style, {
          interactive: false, pane: 'nbmLines', dashArray: dash, lineCap: piece.under && !style.dots ? 'butt' : 'round',
          opacity: piece.under && style.dots ? 0.5 : 1,
        })).addTo(entry.visual);
      });
    });
    if (own) { state.covers = null; }
    // Its lanes may have moved: the glow behind it follows.
    if (state.selected && state.selected.entry === entry) { drawSelection(state); }
  }

  function drawAllLines(state) {
    state.covers = {};
    eachLine(state, function (entry) { entry.path = linePath(state, entry); });
    assignCorridors(state);
    eachLine(state, function (entry) { drawLine(state, entry, true); });
    state.covers = null;
  }

  // Draws every line again at the next frame, once however many times it
  // is asked for before then (an area being dragged changes many times a frame).
  function drawAllLinesSoon(state) {
    if (state.drawPending) { return; }
    state.drawPending = true;
    L.Util.requestAnimFrame(function () {
      state.drawPending = false;
      drawAllLines(state);
    });
  }

  // Moves the points of lines attached to a marker or junction (`key`, see
  // anchorKey) to where it is now.
  function followAnchor(state, key, latlng) {
    eachLine(state, function (entry) {
      var indexes = anchorsOf(entry).filter(function (a) { return a.key === key; });
      if (!indexes.length) { return; }
      var points = entry.layer.getLatLngs().slice();
      indexes.forEach(function (anchor) { points[anchor.index] = latlng; });
      entry.layer.setLatLngs(points);
    });
  }

  // The span of a line nearest to `latlng`.
  function spanAt(state, entry, latlng) {
    var map = state.map;
    var mouse = map.latLngToLayerPoint(latlng);
    var path = entry.path || linePath(state, entry);
    var points = path.latlngs.map(function (ll) { return map.latLngToLayerPoint(ll); });
    var best = null;
    var nearest = Infinity;
    (entry.spans || []).forEach(function (span) {
      for (var i = path.index[span.from]; i < path.index[span.to]; i++) {
        var distance = L.LineUtil.pointToSegmentDistance(mouse, points[i], points[i + 1]);
        if (distance < nearest) { nearest = distance; best = span; }
      }
    });
    return best;
  }

  // The name of what an anchor is: a marker's label or a junction's.
  function anchorName(state, key) {
    var id = key.slice(1);
    if (key[0] === 'm') { return state.markers[id] ? state.markers[id].nbmLabel : '?'; }
    var shape = state.shapes[id];
    return shape ? (shape.data.label || 'junction') : '?';
  }

  // A card listing lines (cables, bundles, circuits), built here from the
  // map's own data, so it shows at once. With no `entries`, just the title
  // and the description, if any.
  function listCard(title, entries, description) {
    var header = '<div class="card mb-0 nbm-card"><div class="card-header py-2"><h5 class="card-title mb-0">' +
      escapeHtml(title) + '</h5></div>';
    if (description) {
      header += '<div class="px-3 py-2 small nbm-card-description' + (entries ? ' border-bottom' : '') + '">' +
        escapeHtml(description) + '</div>';
    }
    if (!entries) { return header + '</div>'; }
    var rows = entries.map(function (entry) {
      var s = entry.data;
      var style = lineStyle(s);
      var dot = style.className
        ? '<span class="nbm-dot text-bg-' + escapeHtml(s.status) + '"></span>'
        : '<span class="nbm-dot" style="background:' + escapeHtml(style.color) + '"></span>';
      var name = escapeHtml(s.route_name || s.label || t('Line'));
      var link = s.route_url ? '<a href="' + s.route_url + '" class="text-truncate">' + name + '</a>' : '<span class="text-truncate">' + name + '</span>';
      var kind = s.route_type ? '<span class="text-secondary small ms-auto text-nowrap">' + escapeHtml(s.route_type) + '</span>' : '';
      return '<div class="list-group-item d-flex align-items-center gap-2 px-3 py-1">' + dot + link + kind + '</div>';
    });
    if (!rows.length) { rows.push('<div class="list-group-item text-secondary px-3 py-1">' + t('No cables') + '</div>'); }
    return header + '<div class="list-group list-group-flush nbm-card-list">' + rows.join('') + '</div></div>';
  }

  // What a shape is called on its card when it has no label.
  var KIND_NAMES = { line: t('Line'), area: t('Area'), circle: t('Circle') };

  // Said when a line or area would have fewer points than it needs.
  function tooFewPoints(kind) {
    return kind === 'area' ? t('An area must have at least 3 points.') : t('A line must have at least 2 points.');
  }

  // `one` and `many` are texts with {count} in them.
  function plural(count, one, many) { return t(count === 1 ? one : many, { count: count }); }

  // What the card shows for the part of a line under the mouse: a bundle's
  // list when other lines run alongside, else the line's own card.
  function lineCard(state, entry, latlng) {
    var span = spanAt(state, entry, latlng);
    var members = span && span.group ? state.groups[span.group] : null;
    if (members && members.length > 1) {
      var ends = span.group.split('|');
      var title = t('{cables} between {start} and {end}', {
        cables: entry.data.wireless
          ? plural(members.length, '{count} wireless link', '{count} wireless links')
          : plural(members.length, '{count} cable', '{count} cables'),
        start: anchorName(state, ends[0]), end: anchorName(state, ends[1]),
      });
      return {
        key: 'group:' + span.group,
        html: listCard(title, members.map(function (m) { return m.entry; })),
        highlight: members,
      };
    }
    var url = entry.data.object && cardUrl(state, 'shape', entry.data.id);
    return url ? { key: url, url: url } : null;
  }

  // The card of a trunk: the lines on it (members: [{entry, span}]).
  function trunkCard(members) {
    var entries = [];
    members.forEach(function (m) { if (entries.indexOf(m.entry) < 0) { entries.push(m.entry); } });
    var title = t('Trunk: {cables}', { cables: plural(entries.length, '{count} cable', '{count} cables') });
    var ids = entries.map(function (entry) { return entry.data.id; }).sort(function (a, b) { return a - b; });
    return { key: 'trunk:' + ids.join(','), html: listCard(title, entries), highlight: members };
  }

  // The card of a junction: the lines running through it.
  function junctionCard(state, entry) {
    var key = 's' + entry.data.id;
    var lines = [];
    var spans = [];
    eachLine(state, function (line) {
      if (!anchorsOf(line).some(function (a) { return a.key === key; })) { return; }
      lines.push(line);
      line.spans.forEach(function (span) { spans.push({ entry: line, span: span }); });
    });
    var title = (entry.data.label || t('Junction')) + ': ' + plural(lines.length, '{count} cable', '{count} cables');
    return { key: 'junction:' + entry.data.id, html: listCard(title, lines, entry.data.description), highlight: spans };
  }

  // Lights up spans ([{entry, span}]) under the mouse, behind the lines.
  function highlight(state, spans) {
    unhighlight(state);
    state.halo = L.layerGroup().addTo(state.map);
    spans.forEach(function (member) {
      var style = spanStyle(member.entry, member.span);
      if (!style) { return; }
      new OffsetLine(member.span.shifted || spanPath(member.entry, member.span), {
        offset: style.offset, weight: style.weight + 10, color: 'var(--tblr-dark)', opacity: 0.45,
        interactive: false, pane: 'nbmHalo',
      }).addTo(state.halo);
      // A dark edge around a white glow: seen on lines of any color, and
      // on light and dark backgrounds alike.
      new OffsetLine(member.span.shifted || spanPath(member.entry, member.span), {
        offset: style.offset, weight: style.weight + 6, color: 'var(--tblr-white)', opacity: 0.9,
        interactive: false, pane: 'nbmHalo',
      }).addTo(state.halo);
    });
  }

  function unhighlight(state) {
    if (state.halo) { state.map.removeLayer(state.halo); state.halo = null; }
  }

  // The one thing picked in the sidebar (or by Show on map), a part from
  // mapParts(), or null. A marker gets the Show on map ring
  // (nbm-pin-highlight), a line or area moving stripes (drawSelection), until
  // something else is picked or the map is clicked.
  function select(state, part) {
    var old = state.selected;
    if (old && old.marker) {
      old.layer.setIcon(markerIcon(old.marker, false));
      old.layer.setZIndexOffset(0);
      applyScale(old.layer);
    }
    state.selected = part;
    if (part && part.marker) {
      part.layer.setIcon(markerIcon(part.marker, true));
      part.layer.setZIndexOffset(1000);
      applyScale(part.layer);
    }
    drawSelection(state);
    // The picked marker is drawn at full size, and its name comes first.
    declutterSoon(state);
  }

  // Draws (again) the stripes on the selected line or area: a dark casing
  // with white dashes moving along it (.nbm-select-*), seen on any cable
  // color and background. Drawn on top of the line and no wider than its
  // lane, so lines beside it stay as they are. A line's stripes follow its
  // drawn spans, lanes included; drawLine() calls this when they move.
  function drawSelection(state) {
    if (!state.selection) { state.selection = L.layerGroup().addTo(state.map); }
    state.selection.clearLayers();
    var entry = state.selected && state.selected.entry;
    if (!entry || !state.map.hasLayer(entry.layer)) { return; }
    // One path drawn twice: the casing, then the dashes on it.
    function stripes(make, weight) {
      var common = { fill: false, interactive: false, pane: 'nbmSelected' };
      make(L.Util.extend({ className: 'nbm-select-casing', weight: weight + 2 }, common)).addTo(state.selection);
      make(L.Util.extend({ className: 'nbm-select-dashes', weight: Math.max(2, weight - 2), dashArray: '6 6' }, common))
        .addTo(state.selection);
    }
    if (entry.spans) {
      var weight = lineStyle(entry.data).weight;
      entry.spans.forEach(function (span) {
        // A bundled span is drawn as one wide bundle down the middle (spanStyle).
        var offset = span.bundled || span.laned ? 0 : span.lane * LANE;
        var path = span.shifted || spanPath(entry, span);
        stripes(function (options) {
          return new OffsetLine(path, L.Util.extend({ offset: offset }, options));
        }, span.bundled ? 11 : weight);
      });
    } else if (entry.layer instanceof L.Circle) {
      stripes(function (options) {
        return L.circle(entry.layer.getLatLng(), L.Util.extend({ radius: entry.layer.getRadius() }, options));
      }, 3);
    } else if (entry.layer.getLatLngs) {
      stripes(function (options) { return L.polygon(entry.layer.getLatLngs(), options); }, 3);
    }
  }

  // Where a line drawn or reshaped at `mouse` (container pixels) snaps to: a
  // marker or junction near it (its middle), or the outline of an area or
  // circle. Returns {latlng, anchor} or null.
  var SNAP_PIXELS = 14;
  var SNAP_MARKER_PIXELS = 22;
  function snapTarget(state, mouse) {
    var map = state.map;
    var best = null;
    function consider(distance, limit, latlng, anchor) {
      if (distance < limit && (!best || distance < best.distance)) {
        best = { distance: distance, latlng: latlng, anchor: anchor };
      }
    }
    Object.keys(state.markers).forEach(function (id) {
      var layer = state.markers[id];
      if (!map.hasLayer(layer)) { return; }
      consider(map.latLngToContainerPoint(layer.getLatLng()).distanceTo(mouse), SNAP_MARKER_PIXELS,
        layer.getLatLng(), { marker: parseInt(id, 10) });
    });
    Object.keys(state.shapes).forEach(function (id) {
      var shape = state.shapes[id];
      if (!map.hasLayer(shape.layer) || shape.data.kind !== 'junction') { return; }
      consider(map.latLngToContainerPoint(shape.layer.getLatLng()).distanceTo(mouse), SNAP_MARKER_PIXELS,
        shape.layer.getLatLng(), { shape: parseInt(id, 10) });
    });
    if (best) { return best; }
    Object.keys(state.shapes).forEach(function (id) {
      var shape = state.shapes[id];
      if (!map.hasLayer(shape.layer) || (shape.data.kind !== 'area' && shape.data.kind !== 'circle')) { return; }
      var point = nearestOnOutline(map, shape, mouse);
      consider(point.distanceTo(mouse), SNAP_PIXELS, map.containerPointToLatLng(point), { shape: parseInt(id, 10) });
    });
    return best;
  }

  // The point on an area's or circle's outline nearest to `mouse` (container pixels).
  function nearestOnOutline(map, shape, mouse) {
    if (shape.data.kind === 'circle') {
      var center = map.latLngToContainerPoint(shape.layer.getLatLng());
      var radius = shape.layer._radius || 0;
      var away = mouse.subtract(center);
      var length = Math.hypot(away.x, away.y) || 1;
      return center.add(away.multiplyBy(radius / length));
    }
    var ring = shape.layer.getLatLngs()[0].map(function (ll) { return map.latLngToContainerPoint(ll); });
    var best = null;
    ring.forEach(function (a, i) {
      var b = ring[(i + 1) % ring.length];
      var point = L.LineUtil.closestPointOnSegment(mouse, a, b);
      if (!best || point.distanceTo(mouse) < best.distanceTo(mouse)) { best = point; }
    });
    return best;
  }

  // Straight lines: a point being drawn or dragged snaps so the piece to a
  // neighboring point runs exactly across or up and down the screen, when it
  // is nearly so already (within ALIGN_PIXELS, or ALIGN_SLOPE on long
  // pieces, but never more than ALIGN_MAX_PIXELS). Each direction snaps on its own, to the nearest neighbor, so a
  // corner can line up with the point before it one way and the point
  // after it the other way, as in a rectangle. Shift snaps to the nearer
  // direction from the first neighbor whatever the angle; Alt turns
  // snapping off. Returns {latlng, guides}: guides are [from, to] latlng
  // pairs to show what lined up.
  var ALIGN_PIXELS = 6;
  var ALIGN_SLOPE = 0.035;   // about 2 degrees
  var ALIGN_MAX_PIXELS = 14;
  function alignPoint(map, latlng, neighbors, original) {
    var free = { latlng: latlng, guides: [] };
    if (!neighbors.length || (original && original.altKey)) { return free; }
    var p = map.latLngToContainerPoint(latlng);
    var points = neighbors.map(function (n) { return map.latLngToContainerPoint(n); });
    var x = null;   // the neighbor whose x the point takes (a vertical piece)
    var y = null;   // the neighbor whose y the point takes (a horizontal piece)
    if (original && original.shiftKey) {
      var first = points[0];
      if (Math.abs(p.x - first.x) < Math.abs(p.y - first.y)) { x = 0; } else { y = 0; }
    } else {
      var bestX = Infinity;
      var bestY = Infinity;
      points.forEach(function (n, i) {
        var limit = Math.min(ALIGN_MAX_PIXELS, Math.max(ALIGN_PIXELS, p.distanceTo(n) * ALIGN_SLOPE));
        var dx = Math.abs(p.x - n.x);
        var dy = Math.abs(p.y - n.y);
        if (dx < limit && dx < bestX) { bestX = dx; x = i; }
        if (dy < limit && dy < bestY) { bestY = dy; y = i; }
      });
    }
    if (x === null && y === null) { return free; }
    var snapped = L.point(x === null ? p.x : points[x].x, y === null ? p.y : points[y].y);
    var at = map.containerPointToLatLng(snapped);
    // On a map that isn't turned, take the neighbor's own coordinate, so
    // the points line up exactly and not just to the pixel.
    var exact = L.latLng(y === null ? at.lat : neighbors[y].lat, x === null ? at.lng : neighbors[x].lng);
    if (map.latLngToContainerPoint(exact).distanceTo(snapped) < 0.5) { at = exact; }
    var guides = [];
    if (x !== null) { guides.push([neighbors[x], at]); }
    if (y !== null) { guides.push([neighbors[y], at]); }
    return { latlng: at, guides: guides };
  }

  // Draws the guides of alignPoint() into `group` (a layer group).
  function showGuides(group, guides) {
    guides.forEach(function (pair) {
      L.polyline(pair, {
        color: 'var(--tblr-orange)', weight: 1.5, dashArray: '3 4', interactive: false, pane: 'nbmJunctions',
      }).addTo(group);
    });
  }

  // Sets or removes (anchor null) what point `index` of a line with `count`
  // points is attached to, in its `ends`.
  function setAnchor(ends, index, count, anchor) {
    var name = index === 0 ? 'start' : index === count - 1 ? 'end' : null;
    if (name) {
      if (anchor) { ends[name] = anchor; } else { delete ends[name]; }
      return;
    }
    ends.via = (ends.via || []).filter(function (via) { return via.point !== index; });
    if (anchor) { ends.via.push(L.Util.extend({ point: index }, anchor)); }
    if (!ends.via.length) { delete ends.via; }
  }

  // Indexes in `list` after a point is added (change +1) or removed (-1) at `index`.
  function shiftIndexes(list, index, change) {
    return (list || [])
      .filter(function (i) { return !(change < 0 && i === index); })
      .map(function (i) { return i >= index ? i + change : i; });
  }

  // Every point in between, for a curved line of `count` points.
  function allInner(count) {
    var list = [];
    for (var i = 1; i < count - 1; i++) { list.push(i); }
    return list;
  }

  // A line as plain data: {points (latlngs), ends, smooth}.
  function lineOf(entry) {
    return { points: entry.layer.getLatLngs().slice(), ends: entry.data.ends || {}, smooth: entry.data.smooth || [] };
  }

  // The points strictly between `from` and `to` of a line, and which of them
  // are smooth (counted from the first of them); reversed when asked.
  function innerOf(line, from, to, reverse) {
    var inner = line.points.slice(from + 1, to);
    var smooth = line.smooth.filter(function (i) { return i > from && i < to; }).map(function (i) { return i - from - 1; });
    if (reverse) {
      inner.reverse();
      smooth = smooth.map(function (i) { return inner.length - 1 - i; });
    }
    return { inner: inner, smooth: smooth };
  }

  // The line with its points strictly between `from` and `to` replaced by
  // `part` (from innerOf), its attachments and smooth points kept in step.
  function replaceInner(line, from, to, part) {
    var change = part.inner.length - (to - from - 1);
    var ends = JSON.parse(JSON.stringify(line.ends || {}));
    if (ends.via) {
      ends.via = ends.via
        .filter(function (via) { return via.point <= from || via.point >= to; })
        .map(function (via) { if (via.point >= to) { via.point += change; } return via; });
      if (!ends.via.length) { delete ends.via; }
    }
    var smooth = line.smooth
      .filter(function (i) { return i <= from || i >= to; })
      .map(function (i) { return i >= to ? i + change : i; })
      .concat(part.smooth.map(function (i) { return i + from + 1; }));
    return { points: line.points.slice(0, from + 1).concat(part.inner, line.points.slice(to)), ends: ends, smooth: smooth };
  }

  // Lines that run between the same two anchors share one path there: after
  // a line is reshaped, the others in its spans take its points (and
  // curves) between those anchors. Returns the lines changed, to be saved.
  function shareSpans(state, entry) {
    var changed = [];
    var keys = [];
    (entry.spans || []).forEach(function (span) {
      if (span.group && keys.indexOf(span.group) < 0) { keys.push(span.group); }
    });
    state.linesReady = false;
    keys.forEach(function (key) {
      assignLanes(state);   // spans as they are after the changes so far
      var own = entry.spans.filter(function (span) { return span.group === key; })[0];
      if (!own) { return; }
      // Seen from the group's first anchor to its second.
      var source = innerOf(lineOf(entry), own.from, own.to, own.sign < 0);
      state.groups[key].forEach(function (member) {
        if (member.entry === entry) { return; }
        var other = member.entry;
        var part = { inner: source.inner.slice(), smooth: source.smooth.slice() };
        if (member.span.sign < 0) {
          part.inner.reverse();
          part.smooth = part.smooth.map(function (i) { return part.inner.length - 1 - i; });
        }
        var result = replaceInner(lineOf(other), member.span.from, member.span.to, part);
        other.data.ends = result.ends;
        other.data.smooth = result.smooth;
        other.layer.setLatLngs(result.points);
        if (changed.indexOf(other) < 0) { changed.push(other); }
      });
    });
    state.linesReady = true;
    relayout(state);
    return changed;
  }

  // A new line between anchors that other lines already run between takes
  // their path there. `line` is plain data (lineOf); returns the new data.
  function adoptPaths(state, line) {
    var count = line.points.length;
    var anchors = [];
    if (line.ends.start) { anchors.push({ index: 0, key: anchorKey(line.ends.start) }); }
    (line.ends.via || []).forEach(function (via) { anchors.push({ index: via.point, key: anchorKey(via) }); });
    if (line.ends.end) { anchors.push({ index: count - 1, key: anchorKey(line.ends.end) }); }
    anchors.sort(function (a, b) { return a.index - b.index; });
    // From the last span back, so earlier indexes stay put.
    for (var i = anchors.length - 2; i >= 0; i--) {
      var a = anchors[i], b = anchors[i + 1];
      if (a.key === b.key) { continue; }
      var group = state.groups[a.key < b.key ? a.key + '|' + b.key : b.key + '|' + a.key];
      if (!group || !group.length) { continue; }
      var leader = group[0];
      var part = innerOf(lineOf(leader.entry), leader.span.from, leader.span.to, leader.span.sign < 0);
      if (a.key > b.key) {
        part.inner.reverse();
        part.smooth = part.smooth.map(function (j) { return part.inner.length - 1 - j; });
      }
      line = replaceInner(line, a.index, b.index, part);
    }
    return line;
  }

  // Keeps `ends` right after a point is added (change +1) or removed (-1)
  // at `index` of a line that now has `count` points.
  function shiftAnchors(ends, index, change, count) {
    if (change < 0) {
      if (index === 0) { delete ends.start; }
      if (index === count) { delete ends.end; }   // the old last point
    }
    var via = [];
    (ends.via || []).forEach(function (item) {
      if (change < 0 && item.point === index) { return; }
      var point = item.point >= index ? item.point + change : item.point;
      var target = L.Util.extend({}, item);
      delete target.point;
      // A point in between that is now the line's first or last: its end.
      if (point === 0 && !ends.start) {
        ends.start = target;
      } else if (point === count - 1 && !ends.end) {
        ends.end = target;
      } else if (point > 0 && point < count - 1) {
        via.push(L.Util.extend({}, item, { point: point }));
      }
    });
    if (via.length) { ends.via = via; } else { delete ends.via; }
  }


  // Place search for world maps: "lat, lon" goes straight there; anything
  // else (a city, an address) is looked up with the geocoder.
  var COORDINATES = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/;

  function placeSearch(map, geocoderUrl) {
    var Control = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        var form = L.DomUtil.create('form', 'nbm-search');
        form.innerHTML = '<input type="search" class="form-control form-control-sm" ' +
          'placeholder="' + escapeHtml(geocoderUrl ? t('Place, address or coordinates') : t('lat, lon')) + '" aria-label="' + escapeHtml(t('Go to')) + '">';
        var input = form.querySelector('input');
        var list = L.DomUtil.create('div', 'list-group shadow-sm mt-1', form);
        // Zooms to a geocoder result: its outline when it has one, else its point.
        function goTo(place) {
          var box = place.boundingbox;  // [south, north, west, east] as strings
          if (box) {
            map.fitBounds([[parseFloat(box[0]), parseFloat(box[2])], [parseFloat(box[1]), parseFloat(box[3])]]);
          } else {
            map.setView([parseFloat(place.lat), parseFloat(place.lon)], 17);
          }
        }
        L.DomEvent.disableClickPropagation(form);
        L.DomEvent.disableScrollPropagation(form);
        L.DomEvent.on(form, 'submit', function (event) {
          L.DomEvent.preventDefault(event);
          var text = input.value.trim();
          var match = text.match(COORDINATES);
          if (match) {
            map.setView([parseFloat(match[1]), parseFloat(match[2])], 17);
            return;
          }
          if (!text || !geocoderUrl) { return; }
          // One search per Enter, no search-as-you-type: OpenStreetMap's
          // geocoder doesn't allow that. Up to five places come back to pick from.
          var url = geocoderUrl + (geocoderUrl.indexOf('?') < 0 ? '?' : '&') +
            'format=json&limit=5&q=' + encodeURIComponent(text);
          input.classList.remove('is-invalid');
          list.innerHTML = '';
          // Same as the tiles: the geocoder wants to see which site asks.
          fetch(url, { referrerPolicy: 'strict-origin-when-cross-origin', headers: { 'Accept': 'application/json' } })
            .then(function (response) { return response.json(); })
            .then(function (results) {
              if (!results.length) { input.classList.add('is-invalid'); return; }
              if (results.length === 1) { goTo(results[0]); return; }
              results.forEach(function (place) {
                var item = L.DomUtil.create('button', 'list-group-item list-group-item-action py-1 px-2 small', list);
                item.type = 'button';
                item.textContent = place.display_name;
                L.DomEvent.on(item, 'click', function () { list.innerHTML = ''; goTo(place); });
              });
            })
            .catch(function () { input.classList.add('is-invalid'); });
        });
        return form;
      },
    });
    return new Control();
  }

  // Small per-browser settings (chosen layer, filters). Storage may be
  // unavailable (private windows); the map then simply starts as default.
  function remembered(key) {
    try { return window.localStorage.getItem('netbox-map.' + key); } catch (e) { return null; }
  }
  function remember(key, value) {
    try { window.localStorage.setItem('netbox-map.' + key, value); } catch (e) { /* not kept */ }
  }
  function forget(key) {
    try { window.localStorage.removeItem('netbox-map.' + key); } catch (e) { /* nothing kept */ }
  }

  // Shows one background layer, hiding the one before.
  function setBaseLayer(state, name) {
    var layer = state.baseLayers[name];
    if (!layer) { return; }
    if (state.baseLayer) { state.map.removeLayer(state.baseLayer); }
    layer.addTo(state.map);
    state.baseLayer = layer;
    state.baseLayerName = name;
    remember('base-layer', name);
    if (state.onBaseLayer) { state.onBaseLayer(); }
  }

  // One background layer from base_layers: plain tiles, or a vector style
  // (MapLibre). NetBox (Django) tells browsers to send no Referer to other
  // sites, and OpenStreetMap's tile servers refuse requests without one, so
  // tile requests send just NetBox's address (no page path).
  function backgroundLayer(layer, data, maxZoom, rotation) {
    var tileOptions = L.Util.extend({}, layer, {
      maxNativeZoom: layer.max_zoom,
      maxZoom: maxZoom,
      referrerPolicy: 'strict-origin-when-cross-origin',
    });
    delete tileOptions.name;
    delete tileOptions.url;
    delete tileOptions.max_zoom;
    var tiles = layer.style
      ? new VectorLayer(L.Util.extend(tileOptions, { rotation: rotation }))
      : new (rotation ? TurnedTileLayer : MapTileLayer)(layer.url, tileOptions);
    tiles.nbmOffset = (data.layer_offsets || {})[layer.name] || null;
    return tiles;
  }

  // An overlay image, or null when it has no place yet. On an image-only map
  // an overlay that isn't placed sits at its own pixel size from the
  // bottom-left corner.
  function overlayLayer(overlay, data, rotation) {
    var corners = overlay.bounds;
    if (!corners && data.image_only) { corners = [[0, 0], [overlay.height || 1000, overlay.width || 1000]]; }
    if (!corners) { return null; }
    return new (rotation ? TurnedImageOverlay : L.ImageOverlay)(overlay.url, corners, {
      opacity: overlay.opacity / 100, zIndex: overlay.weight, interactive: false,
    });
  }

  // An area (polygon) or circle shape.
  function areaLayer(shape, style, rotation) {
    var points = shape.points.map(function (p) { return toLatLng(p[0], p[1]); });
    if (shape.kind === 'circle') {
      return new (rotation ? TurnedCircle : L.Circle)(points[0], Object.assign({ radius: shape.radius }, style));
    }
    return L.polygon(points, style);
  }

  // A circle's bounds. They need the map's view, which isn't set while the
  // map is being drawn, so they are worked out from the radius here.
  function circleBounds(shape, data) {
    var center = toLatLng(shape.points[0][0], shape.points[0][1]);
    return data.image_only
      ? L.latLngBounds([center.lat - shape.radius, center.lng - shape.radius],
                       [center.lat + shape.radius, center.lng + shape.radius])
      : center.toBounds(shape.radius * 2);
  }

  //
  // Pictures of maps in the maps grid.
  //

  // The size of the map on a map's own page (see .nbm-map and .nbm-sidebar
  // in map.css) when it would be opened in this window. `width` is the
  // width of the page's content, the same on both pages.
  function mapPageSize(width) {
    var rem = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
    var wide = window.innerWidth > 768;
    // The map's page measures what else it shows (fitToWindow) and keeps it.
    var around = parseInt(remembered('page-around'), 10) || 260;
    return L.point(wide ? width - 18 * rem : width, Math.max(PAGE_MIN_HEIGHT, window.innerHeight - around));
  }

  // The lowest the map on its own page gets, so a very short window still
  // shows a usable map (the page scrolls then). Matches min-height in map.css.
  var PAGE_MIN_HEIGHT = 220;

  // Makes the map's own page fit the window, so that the page has no scroll
  // bar: the map and sidebar get the height left over by the header, tabs,
  // card title, toolbar and footer. Their height is measured, not guessed,
  // because NetBox, themes and the editor toolbar change it. On narrow
  // screens the sidebar sits under the map and the page scrolls, as before.
  function fitToWindow(layout, onChange) {
    var narrow = window.matchMedia('(max-width: 768px)');
    function fit() {
      if (narrow.matches) {
        layout.style.removeProperty('--nbm-height');
      } else {
        // Made taller than the window first, so the page surely overflows:
        // what overflows then is exactly what the rest of the page takes.
        // Both happen before the browser paints, so nothing flickers.
        var tall = window.innerHeight * 2;
        layout.style.setProperty('--nbm-height', tall + 'px');
        var around = document.documentElement.scrollHeight - tall;
        layout.style.setProperty('--nbm-height', Math.max(PAGE_MIN_HEIGHT, window.innerHeight - around) + 'px');
        remember('page-around', around);
      }
      if (onChange) { onChange(); }
    }
    fit();
    window.addEventListener('resize', fit);
    // Fonts and pictures can change the header's height once they arrive.
    window.addEventListener('load', fit);
    return fit;
  }

  // A still picture of one map's start view, as the map's page opens it:
  // the same middle, zoom, turn, background, images, areas and circles.
  // Markers, lines, junctions, labels and controls are left out, and
  // nothing reacts to the mouse (the card's link takes the clicks).
  // `pageWidth` is the width of the page's content.
  function renderThumbnail(element, data, background, pageWidth) {
    var rotation = ((data.rotation || 0) % 360 + 360) % 360;
    var mapOptions = {
      // Any zoom, so the picture holds just what the page shows.
      zoomSnap: 0, zoomControl: false, attributionControl: false,
      dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false,
      boxZoom: false, keyboard: false, fadeAnimation: false, zoomAnimation: false, markerZoomAnimation: false,
    };
    if (data.image_only) {
      mapOptions.crs = L.CRS.Simple;
      mapOptions.minZoom = -10;
      mapOptions.maxZoom = 8;
    } else {
      mapOptions.maxZoom = Math.max(MAX_ZOOM, background ? background.max_zoom || 0 : 0);
    }
    if (rotation) { mapOptions.crs = turnedCrs(mapOptions.crs || L.CRS.EPSG3857, rotation); }
    var map = L.map(element, mapOptions);
    if (rotation) { map.getBoundsZoom = getBoundsZoom; }
    map.createPane('nbmAreas').style.zIndex = 410;

    if (background && !data.image_only) { backgroundLayer(background, data, mapOptions.maxZoom, rotation).addTo(map); }
    // Everything the map's page fits its view to: what is drawn here, and
    // the extent of what isn't (markers, lines, junctions), from the server.
    var bounds = L.latLngBounds([]);
    if (data.extent) { bounds.extend(data.extent); }
    data.overlays.slice().sort(function (a, b) { return a.weight - b.weight; }).forEach(function (overlay) {
      var layer = overlayLayer(overlay, data, rotation);
      if (layer) { bounds.extend(layer.addTo(map).getBounds()); }
    });
    // Lower levels first, as on the map.
    data.shapes.slice().sort(function (a, b) { return (a.level || 0) - (b.level || 0); }).forEach(function (shape) {
      if (shape.kind !== 'area' && shape.kind !== 'circle') { return; }
      var style = { color: shapeColor(shape), weight: 2, fillOpacity: 0.2, pane: 'nbmAreas', interactive: false };
      var layer = areaLayer(shape, style, rotation).addTo(map);
      bounds.extend(shape.kind === 'circle' ? circleBounds(shape, data) : layer.getBounds());
    });

    // The page's start view, scaled down from the page's map to this card
    // so the card shows the same stretch of map.
    var page = mapPageSize(pageWidth);
    var card = map.getSize();
    var scale = Math.min(card.x / page.x, card.y / page.y);
    if (data.default_view) {
      map.setView(toLatLng(data.default_view.x, data.default_view.y), data.default_view.zoom + Math.log2(scale));
    } else if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [30 * scale, 30 * scale] });
    } else if (data.image_only) {
      map.setView([0, 0], Math.log2(scale));
    } else {
      map.setView([20, 0], 2 + Math.log2(scale));
    }
    return map;
  }

  // Draws the pictures in the maps grid. `data` is thumbnails.grid_data():
  // the backgrounds and one entry per map, keyed by the cards'
  // data-nbm-thumb. Each picture is drawn once its card scrolls into view.
  function thumbnails(container, data) {
    // The background the user last picked on a map, else the first one, so
    // the pictures look like the maps open.
    defaultColors = data.default_colors || {};
    data.default_hidden = data.default_hidden || [];
    var layers = data.backgrounds || [];
    var saved = remembered('base-layer');
    var background = layers.filter(function (l) { return l.name === saved; })[0] || layers[0] || null;
    var credit = container.querySelector('.nbm-thumb-credit');
    if (credit) {
      if (background && background.attribution) { credit.querySelector('span').innerHTML = background.attribution; }
      credit.hidden = !background;
    }
    var row = container.querySelector('.row') || container;

    function draw(element) {
      var map = data.maps[element.getAttribute('data-nbm-thumb')];
      if (!map) { return; }
      var picture = document.createElement('div');
      picture.className = 'nbm-thumb-map';
      element.appendChild(picture);
      try {
        renderThumbnail(picture, map, background, row.clientWidth);
        element.classList.add('nbm-thumb-drawn');
      } catch (error) {
        // A broken map keeps its icon; the others are still drawn.
        element.removeChild(picture);
        if (window.console) { window.console.warn('Map picture failed:', error); }
      }
    }
    var cards = Array.prototype.slice.call(container.querySelectorAll('[data-nbm-thumb]'));
    if (!('IntersectionObserver' in window)) { cards.forEach(draw); return; }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) { return; }
        observer.unobserve(entry.target);
        draw(entry.target);
      });
    }, { rootMargin: '200px' });
    cards.forEach(function (card) { observer.observe(card); });
  }

  // Smooth zoom for the mouse wheel and the trackpad. Leaflet's own wheel
  // zoom gathers the wheel for a moment and then jumps a whole step, which a
  // trackpad, sending many small events, shows as choppy. This handler
  // follows every event at once, the way a phone pinch does, and settles on
  // the nearest zoom step when the wheel stops, so tiles stay sharp.
  // Map option smoothWheelZoom: true, or 'ctrl' to zoom only with Ctrl held
  // (a trackpad pinch counts as Ctrl + wheel in browsers).
  var WHEEL_PX_PER_LEVEL = 160;   // trackpad scrolling: pixels per zoom level
  var WHEEL_NOTCH = 0.5;          // zoom levels for one mouse wheel notch, as before
  var WHEEL_SETTLE_MS = 120;      // quiet time before the zoom settles on a step
  var WHEEL_EASE = 0.3;           // share of the remaining zoom done each frame

  var SmoothWheelZoom = L.Handler.extend({
    addHooks: function () {
      var container = this._map.getContainer();
      L.DomEvent.on(container, 'wheel', this._onWheel, this);
      // Safari sends a trackpad pinch as gesture events instead of a wheel.
      L.DomEvent.on(container, 'gesturestart', this._onGestureStart, this);
      L.DomEvent.on(container, 'gesturechange', this._onGestureChange, this);
      this._map.on('dragstart', this._finish, this);
    },

    removeHooks: function () {
      var container = this._map.getContainer();
      L.DomEvent.off(container, 'wheel', this._onWheel, this);
      L.DomEvent.off(container, 'gesturestart', this._onGestureStart, this);
      L.DomEvent.off(container, 'gesturechange', this._onGestureChange, this);
      this._map.off('dragstart', this._finish, this);
      this._finish();
    },

    _onWheel: function (event) {
      var map = this._map;
      if (map.options.smoothWheelZoom === 'ctrl' && !(event.ctrlKey || event.metaKey)) { return; }
      L.DomEvent.stop(event);
      // A zoom animation (a button, a fit) runs to its end first.
      if (map._animatingZoom) { return; }
      var levels;
      if (event.deltaMode !== 0) {
        // A mouse wheel that counts in lines or pages: one notch at a time.
        levels = event.deltaY < 0 ? WHEEL_NOTCH : -WHEEL_NOTCH;
      } else if (event.ctrlKey && Math.abs(event.deltaY) < 50) {
        // A trackpad pinch: browsers size it so that 100 px is a scale of e,
        // so this follows the fingers exactly.
        levels = -event.deltaY / (100 * Math.LN2);
      } else {
        // Trackpad scrolling or a pixel-counting mouse wheel. A mouse notch
        // (around 100 px) is capped at one notch.
        levels = -event.deltaY / WHEEL_PX_PER_LEVEL;
        levels = Math.max(-WHEEL_NOTCH, Math.min(WHEEL_NOTCH, levels));
      }
      // Big jumps (mouse notches) are eased in over a few frames; the small
      // ones a trackpad sends are shown as they come.
      this._zoomBy(levels, map.mouseEventToContainerPoint(event), Math.abs(levels) >= 0.2);
    },

    _onGestureStart: function (event) {
      if (this._map.options.smoothWheelZoom === 'ctrl') { return; }
      L.DomEvent.preventDefault(event);
      this._gestureZoom = this._active ? this._target : this._map.getZoom();
    },

    _onGestureChange: function (event) {
      if (this._gestureZoom === undefined) { return; }
      L.DomEvent.preventDefault(event);
      var target = this._gestureZoom + Math.log(event.scale) / Math.LN2;
      var current = this._active ? this._target : this._map.getZoom();
      this._zoomBy(target - current, this._map.mouseEventToContainerPoint(event), false);
    },

    // Moves the zoom target by `levels`, keeping the place under `point` still.
    _zoomBy: function (levels, point, ease) {
      var map = this._map;
      if (!this._active) {
        map.stop();
        map._moveStart(true, false);
        this._active = true;
        this._zoom = this._target = map.getZoom();
        this._point = null;
      }
      if (!this._point || !point.equals(this._point)) {
        this._point = point;
        this._anchor = map.containerPointToLatLng(point);
      }
      this._target = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), this._target + levels));
      this._ease = ease;
      this._settling = false;
      this._lastInput = Date.now();
      if (!this._frame) { this._frame = L.Util.requestAnimFrame(this._step, this); }
    },

    // One animation frame: zoom toward the target, and once the wheel has
    // been quiet a moment, toward the nearest step.
    _step: function () {
      this._frame = null;
      var map = this._map;
      if (!this._settling && Date.now() - this._lastInput > WHEEL_SETTLE_MS) {
        var snap = map.options.zoomSnap;
        if (snap) { this._target = map._limitZoom(Math.round(this._target / snap) * snap); }
        this._settling = true;
      }
      var gap = this._target - this._zoom;
      var zoom = (this._ease || this._settling) ? this._zoom + gap * WHEEL_EASE : this._target;
      if (Math.abs(this._target - zoom) < 0.002) { zoom = this._target; }
      this._zoom = zoom;
      var done = this._settling && zoom === this._target;
      // While zooming, background tiles are only scaled ("pinch"), as in a
      // phone pinch; the last move loads the tiles for the final zoom.
      map._move(this._centerAt(zoom), zoom, done ? undefined : { pinch: true });
      if (done) {
        this._finish();
      } else {
        this._frame = L.Util.requestAnimFrame(this._step, this);
      }
    },

    // The map center at `zoom` that keeps the anchor under the pointer.
    _centerAt: function (zoom) {
      var map = this._map;
      var offset = this._point.subtract(map.getSize().divideBy(2));
      return map.unproject(map.project(this._anchor, zoom).subtract(offset), zoom);
    },

    _finish: function () {
      if (!this._active) { return; }
      if (this._frame) { L.Util.cancelAnimFrame(this._frame); this._frame = null; }
      this._active = false;
      this._gestureZoom = undefined;
      this._map._moveEnd(true);
    }
  });
  L.Map.mergeOptions({ smoothWheelZoom: false });
  L.Map.addInitHook('addHandler', 'smoothWheelZoom', SmoothWheelZoom);

  // A small map inside another object's page (inc/map_embed.html) lets the
  // mouse wheel scroll the page: otherwise scrolling past the card zooms the
  // map instead, far out of the area or in past its background, and the page
  // stops scrolling. Ctrl (or Cmd) + wheel zooms the map, as on most sites;
  // a plain wheel shows a short hint and the page scrolls on.
  function guardWheel(element) {
    var hint = L.DomUtil.create('div', 'nbm-wheel-hint', element);
    hint.textContent = t('Use Ctrl + scroll to zoom the map');
    var hideTimer = null;
    L.DomEvent.on(element, 'wheel', function (event) {
      if (!(event.ctrlKey || event.metaKey)) {
        hint.classList.add('nbm-shown');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(function () { hint.classList.remove('nbm-shown'); }, 1200);
        return;   // not handled: the page scrolls
      }
      // Ctrl + wheel (or a trackpad pinch) zooms the map: SmoothWheelZoom.
      hint.classList.remove('nbm-shown');
    });
  }

  function render(element, data, options) {
    options = options || {};
    // The map's own page is sized to the window (fitToWindow), which needs
    // the whole page, footer included, so it waits until the page is read.
    if (element.closest('.nbm-layout') && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { render(element, data, options); });
      return null;
    }
    var edit = !!options.edit;
    csrfToken = data.csrf_token || csrfToken;
    defaultColors = data.default_colors || {};
    var layers = data.image_only ? [] : data.tiles.layers;
    // World maps zoom in half steps. Leaflet rounds to the nearest tile
    // level, so at a half step it shows the next level's tiles a little
    // smaller, which stays sharp; quarter steps would stretch tiles and blur
    // them. Image-only maps can go in quarter steps.
    var step = data.image_only ? 0.25 : 0.5;
    // Wheel and trackpad zoom go through SmoothWheelZoom, not Leaflet's own.
    var mapOptions = {
      zoomSnap: step, zoomDelta: step, scrollWheelZoom: false, smoothWheelZoom: true,
      attributionControl: !data.image_only
    };
    if (data.image_only) {
      mapOptions.crs = L.CRS.Simple;
      mapOptions.minZoom = -6;
      mapOptions.maxZoom = 8;
    } else {
      // Past a tile server's last level its last tiles are enlarged.
      mapOptions.maxZoom = Math.max.apply(null, [MAX_ZOOM].concat(layers.map(function (l) { return l.max_zoom; })));
    }
    var rotation = ((data.rotation || 0) % 360 + 360) % 360;
    if (rotation) { mapOptions.crs = turnedCrs(mapOptions.crs || L.CRS.EPSG3857, rotation); }
    // A small map in another object's page leaves the wheel to the page
    // and zooms only with Ctrl held.
    var embedded = element.classList.contains('nbm-compact');
    if (embedded) { mapOptions.smoothWheelZoom = 'ctrl'; }
    // On the map's own page the map is sized to the window before it opens,
    // so its first view fits the whole map into what is actually shown.
    var layout = !embedded && element.closest('.nbm-layout');
    var refit = layout ? fitToWindow(layout, function () { if (map) { map.invalidateSize(); } }) : null;
    var map = L.map(element, mapOptions);
    if (embedded) {
      guardWheel(element);
      // Lines and shapes of every pane go on one canvas (CardCanvas).
      // Its own pane, above the overlay images and below the markers.
      map.createPane('nbmCanvas').style.zIndex = 410;
      var canvas = new CardCanvas({ pane: 'nbmCanvas' });
      map._createRenderer = function () { return canvas; };
    }
    if (rotation) { map.getBoundsZoom = getBoundsZoom; }
    if (map.attributionControl) { map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>'); }

    // Background layers (world maps). One is shown at a time; the user's
    // last choice is remembered in the browser.
    var baseLayers = {};
    layers.forEach(function (layer) {
      baseLayers[layer.name] = backgroundLayer(layer, data, mapOptions.maxZoom, rotation);
    });

    // Layers of drawing, bottom up: images (Leaflet's overlay pane), areas
    // and circles, the light behind lines under the mouse, lines, trunks
    // (over the lines they hold), the picked line, junctions, markers (Leaflet's marker pane), then names. Lines and junctions
    // above areas also take the mouse before them, so a cable under a
    // street can still be pointed at.
    [['nbmAreas', 410], ['nbmHalo', 415], ['nbmLines', 420], ['nbmTrunks', 422], ['nbmSelected', 425], ['nbmJunctions', 430], ['nbmLabels', 640]].forEach(function (pane) {
      map.createPane(pane[0]).style.zIndex = pane[1];
    });

    // Everything placed on the map, for fitting the view to it.
    var bounds = L.latLngBounds([]);
    var state = {
      map: map, data: data, overlays: {}, markers: {}, shapes: {}, cards: {}, tool: null, bounds: bounds,
      baseLayers: baseLayers, baseLayer: null, edit: edit,
      // A small map in another object's page (device, rack, site, location)
      // shows nothing on hover: no cards, no tooltips, no hidden names.
      // Clicks still open the objects.
      embedded: embedded,
    };
    // The health dot's tooltip too.
    if (embedded) { data.markers.forEach(function (m) { if (m.health) { m.health = { color: m.health.color }; } }); }
    var names = Object.keys(baseLayers);
    if (names.length) {
      var saved = remembered('base-layer');
      setBaseLayer(state, names.indexOf(saved) >= 0 ? saved : names[0]);
    }

    // Overlays, lowest weight first. On an image-only map an overlay that
    // isn't placed yet sits at its own pixel size from the bottom-left corner.
    data.overlays.slice().sort(function (a, b) { return a.weight - b.weight; }).forEach(function (overlay) {
      var layer = overlayLayer(overlay, data, rotation);
      if (!layer) { return; }
      layer.addTo(map);
      state.overlays[overlay.id] = { data: overlay, layer: layer };
      bounds.extend(layer.getBounds());
    });

    // Shapes, lower levels first, so higher areas are drawn over them.
    data.shapes.slice().sort(function (a, b) { return (a.level || 0) - (b.level || 0); }).forEach(function (shape) {
      var style = {
        color: shapeColor(shape), weight: 3, fillOpacity: 0.2, pane: 'nbmAreas', className: shape.link_url ? 'nbm-shape-link' : '',
      };
      var points = shape.points.map(function (p) { return toLatLng(p[0], p[1]); });
      var layer;
      if (shape.kind === 'circle' || shape.kind === 'area') {
        layer = areaLayer(shape, style, rotation);
      } else if (shape.kind === 'junction') {
        // A ring that lines run through; sizeJunctions() sets its size.
        layer = L.circleMarker(points[0], {
          radius: JUNCTION_ALONE, color: shapeColor(shape), weight: 2, fillOpacity: 1, pane: 'nbmJunctions', className: 'nbm-junction',
        });
      } else {
        // Seen through; drawLine() draws what is seen (see "Lines" above).
        layer = new HitLine(points, { opacity: 0, weight: 14, pane: 'nbmLines' });
      }
      var entry = { data: shape, layer: layer };
      if (shape.kind === 'line') {
        entry.visual = L.layerGroup();
        layer.on('add', function () { entry.visual.addTo(map); });
        layer.on('remove', function () { map.removeLayer(entry.visual); });
        layer.nbmRedraw = function () {
          if (!state.linesReady) { return; }
          // Points added or removed: the spans change, for other lines too.
          if (entry.drawnPoints !== layer.getLatLngs().length) { relayout(state); } else { drawLine(state, entry); }
        };
      } else if (shape.kind !== 'junction') {
        // Lines under this area or circle are drawn again when it changes.
        (layer.setLatLngs ? ['setLatLngs'] : ['setLatLng', 'setRadius']).forEach(function (method) {
          var original = layer[method];
          layer[method] = function () {
            var result = original.apply(this, arguments);
            if (state.linesReady) { drawAllLinesSoon(state); }
            return result;
          };
        });
      }
      layer.addTo(map);
      // A circle's bounds need the map's view, which isn't set yet: work them out here.
      if (shape.kind === 'junction') {
        bounds.extend(points[0]);
      } else if (shape.kind === 'circle') {
        bounds.extend(circleBounds(shape, data));
      } else {
        bounds.extend(layer.getBounds());
      }
      state.shapes[shape.id] = entry;
      var tooltip = shape.label || '';
      // A plain line's, area's or circle's card: its label and description.
      var ownCard = shape.description || (shape.kind === 'line' && tooltip)
        ? { key: 'own', html: listCard(tooltip || KIND_NAMES[shape.kind], null, shape.description) } : null;
      if (shape.kind === 'line') {
        // Lines show their cable's card, or the bundle they run in; plain
        // lines on their own show their label and description.
        hoverCard(state, layer, function (event) { return lineCard(state, entry, event.latlng) || ownCard; });
      } else if (shape.kind === 'junction') {
        hoverCard(state, layer, function () { return junctionCard(state, entry); });
      } else {
        // An area's or circle's label is always shown, in its middle (added
        // once the view is set, like marker names); its description when
        // the mouse rests on it.
        if (tooltip) { entry.label = tooltip; }
        if (ownCard) { hoverCard(state, layer, function () { return ownCard; }); }
      }
      if (edit && (data.can.change_shape || data.can.delete_shape)) {
        var html = '<strong>' + escapeHtml(shape.label || shape.route_name || shape.kind) + '</strong><br>';
        var links = [];
        if (data.can.change_shape) {
          var reshape = { circle: t('Move or resize'), junction: t('Move') }[shape.kind] || t('Edit points');
          links.push('<a href="#" data-nbm-reshape="' + shape.id + '">' + reshape + '</a>');
          links.push('<a href="' + shape.edit_url + '">' + (shape.kind === 'line' ? t('Label, color, route') : t('Label, color, link')) + '</a>');
        }
        if (data.can.delete_shape) { links.push('<a href="#" data-nbm-delete-shape="' + shape.id + '">' + t('Delete') + '</a>'); }
        // Built each time it opens: a label dragged while editing can be put back.
        layer.bindPopup(function () {
          var reset = data.can.change_shape && shape.label_position && entry.resetLabel
            ? ['<a href="#" data-nbm-reset-label="s' + shape.id + '">' + t('Reset label position') + '</a>'] : [];
          return html + links.concat(reset).join(' · ');
        });
      } else if (shape.link_url) {
        // A shape linked to another map opens it, like a map marker.
        layer.on('click', function () { window.location.href = shape.link_url; });
      }
    });

    state.linesReady = true;
    relayout(state);
    // Lines close together in the new view move apart (assignCorridors).
    map.on('moveend', function () { drawAllLinesSoon(state); });

    // Markers. A marker for another map opens it on click; others show a popup.
    data.markers.forEach(function (marker) { addMarker(state, marker, edit); });

    // Start fitted to everything on the map, or zoomed in on the highlighted marker.
    function fitAll() {
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [30, 30] });
      } else if (data.image_only) {
        map.setView([0, 0], 0);
      } else {
        map.setView([20, 0], 2);
      }
    }
    // The map's own start view when it has one, otherwise everything on it.
    function startView() {
      if (data.default_view) {
        map.setView(toLatLng(data.default_view.x, data.default_view.y), data.default_view.zoom);
      } else {
        fitAll();
      }
    }
    startView();
    var focus = data.highlight && state.markers[data.highlight];
    if (focus) {
      // Closer in, centered on the highlighted marker.
      var zoom = data.image_only ? map.getZoom() + 1 : Math.max(map.getZoom(), 17);
      // Not animated: a zoom animation started while the page loads can be
      // left unfinished, and the next zoom (a sidebar click) then does nothing.
      map.setView(focus.getLatLng(), zoom, { animate: false });
      state.selected = { layer: focus, marker: focus.nbmData };
    }
    fitButton(startView, !!data.default_view).addTo(map);
    // Saving the map as PNG, SVG or PDF (export.js).
    if (window.NetBoxMapExport) { NetBoxMapExport.control(map, data.name).addTo(map); }
    // Place search is for finding where to draw, so it is part of the editor.
    if (!data.image_only && edit) { placeSearch(map, data.tiles.geocoder_url).addTo(map); }
    if (rotation) { northArrow(rotation).addTo(map); }
    if (options.sidebar) {
      buildSidebar(state, options.sidebar);
      sidebarToggle(state, options.sidebar);
    } else {
      // Map cards on other pages open with the same view as the map page.
      applyView(state, mapParts(state), shownView(state));
    }

    // Names under the markers. Added once the view is set: a label that is
    // always shown needs the map's position to draw itself.
    Object.keys(state.markers).forEach(function (id) { addLabel(state, state.markers[id]); });
    Object.keys(state.shapes).forEach(function (id) {
      if (state.shapes[id].label) { addAreaLabel(state, state.shapes[id]); }
    });
    state.ready = true;
    // Crowded pins shrink and names move aside (declutter). Distances on
    // the screen only change with the zoom, not when the map is moved.
    map.on('zoomend', function () { declutterSoon(state); });
    declutter(state);

    // The element may have been sized after the map started (cards, tabs).
    setTimeout(function () { map.invalidateSize(); }, 0);

    if (edit) {
      startEditor(state, options.toolbar);
    } else if (options.sidebar && Object.keys(data.can).some(function (name) { return data.can[name]; })) {
      // On the map's own page, right-click offers the editor to those who may
      // edit, the same as the Edit Map button (map.html). The editor has its
      // own right-click menu, for adding markers.
      editMenu(state);
    }
    return map;
  }

  // The right-click menu outside the editor: one item, Edit Map.
  function editMenu(state) {
    var map = state.map;
    var menu = null;
    function close() {
      if (menu) { menu.remove(); menu = null; }
    }
    map.on('contextmenu', function (event) {
      close();
      hideCard(state);
      menu = mapMenu(map, event.containerPoint);
      var item = L.DomUtil.create('a', 'btn btn-sm btn-ghost-secondary w-100 text-start', menu);
      // ?edit=start keeps a copy of the map for Discard first (views.py).
      item.href = state.data.url + '?edit=start';
      item.innerHTML = '<i class="mdi mdi-pencil"></i> ' + escapeHtml(t('Edit Map'));
    });
    map.on('click movestart', close);
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape') { close(); } });
  }

  //
  // Sidebar (on a map's own page): where the map is, the background layer,
  // what to show, links to other maps, and the devices, racks and cables
  // on the map.
  //

  // What sort of thing each part of the map is, for the filters.
  var CATEGORIES = [
    { key: 'device', text: t('Devices'), icon: 'server' },
    { key: 'rack', text: t('Racks'), icon: 'server-network' },
    { key: 'map', text: t('Map links'), icon: 'map-marker-path' },
    { key: 'other', text: t('Other objects'), icon: 'map-marker' },
    { key: 'label', text: t('Labels'), icon: 'label-outline' },
    { key: 'cable', text: t('Cables'), icon: 'cable-data' },
    { key: 'wireless', text: t('Wireless links'), icon: 'wifi' },
    { key: 'area', text: t('Areas'), icon: 'vector-polygon' },
    { key: 'line', text: t('Lines'), icon: 'vector-polyline' },
    { key: 'circle', text: t('Circles'), icon: 'vector-circle' },
    { key: 'junction', text: t('Junctions'), icon: 'circle-double' },
    { key: 'image', text: t('Images'), icon: 'image-outline' },
  ];

  function markerCategory(marker) {
    if (marker.map_link) { return 'map'; }
    if (!marker.object) { return 'label'; }
    if (marker.object.indexOf('dcim.device:') === 0) { return 'device'; }
    if (marker.object.indexOf('dcim.rack:') === 0) { return 'rack'; }
    return 'other';
  }

  // Every drawn layer with its category: [{category, layer, ...}].
  function mapParts(state) {
    var parts = [];
    state.data.markers.forEach(function (marker) {
      var layer = state.markers[marker.id];
      if (layer) { parts.push({ category: markerCategory(marker), layer: layer, marker: marker }); }
    });
    Object.keys(state.shapes).forEach(function (id) {
      var shape = state.shapes[id];
      var category = shape.data.wireless ? 'wireless' : (shape.data.object ? 'cable' : shape.data.kind);
      parts.push({ category: category, layer: shape.layer, shape: shape.data, entry: shape });
    });
    Object.keys(state.overlays).forEach(function (id) {
      parts.push({ category: 'image', layer: state.overlays[id].layer });
    });
    return parts;
  }

  function sidebarSection(aside, title) {
    var section = L.DomUtil.create('div', 'nbm-side-section', aside);
    var heading = L.DomUtil.create('div', 'nbm-side-title', section);
    heading.textContent = title;
    return section;
  }

  // A link list: items are {text, url, icon, onClick}. onClick (zoom to it)
  // wins over the link for the text; the link then gets its own icon.
  function sidebarList(section, items) {
    var list = L.DomUtil.create('div', 'list-group list-group-flush', section);
    items.forEach(function (item) {
      var row = L.DomUtil.create('div', 'list-group-item d-flex align-items-center gap-2 px-2 py-1', list);
      // The dot repeats the marker's color: a color value, else a status class.
      if (item.dotColor) {
        L.DomUtil.create('span', 'nbm-dot', row).style.backgroundColor = item.dotColor;
      } else if (item.dot) {
        L.DomUtil.create('span', 'nbm-dot text-bg-' + item.dot, row);
      }
      var name = L.DomUtil.create('a', 'flex-fill text-truncate', row);
      name.textContent = item.text;
      name.href = item.onClick ? '#' : item.url;
      if (item.onClick) {
        name.title = t('Show on the map');
        L.DomEvent.on(name, 'click', function (event) { L.DomEvent.preventDefault(event); item.onClick(); });
        if (item.url) {
          var open = L.DomUtil.create('a', 'text-secondary', row);
          open.href = item.url;
          open.title = t('Open');
          open.innerHTML = '<i class="mdi mdi-open-in-new"></i>';
        }
      }
      row.nbmText = item.text.toLowerCase();
    });
    return list;
  }

  // A device's role as a key in the list of what is off: 'role:<id>', or
  // 'role:none' for devices whose role the user may not view.
  function roleKey(part) { return 'role:' + (part.marker.role ? part.marker.role.id : 'none'); }

  function viewKey(state) { return 'view.' + state.data.id; }

  function sameKeys(a, b) {
    return a.length === b.length && a.every(function (key) { return b.indexOf(key) >= 0; });
  }

  // What is off when the map opens: this browser's own choice for this map
  // if the person changed a switch here, otherwise the map's default
  // (Map.default_hidden). Before maps had a default, the choice was kept
  // once for all maps; a map without a default still starts from that.
  function shownView(state) {
    try {
      var own = JSON.parse(remembered(viewKey(state)));
      if (Array.isArray(own)) { return own; }
    } catch (e) { /* not kept or unreadable: use the default */ }
    if (state.data.default_hidden.length) { return state.data.default_hidden.slice(); }
    var old = (remembered('hidden') || '').split(',').filter(Boolean);
    (remembered('hidden-roles') || '').split(',').filter(Boolean).forEach(function (role) { old.push('role:' + role); });
    return old;
  }

  // Shows and hides the parts of the map for a list of what is off.
  function applyView(state, parts, hiddenKeys) {
    var map = state.map;
    parts.forEach(function (part) {
      var show = hiddenKeys.indexOf(part.category) < 0 &&
        !(part.category === 'device' && hiddenKeys.indexOf(roleKey(part)) >= 0);
      if (show && !map.hasLayer(part.layer)) { part.layer.addTo(map); }
      if (!show && map.hasLayer(part.layer)) { map.removeLayer(part.layer); }
    });
    // Names are hidden by CSS (map.css), so declutter keeps their places.
    L.DomUtil[hiddenKeys.indexOf('names') >= 0 ? 'addClass' : 'removeClass'](map.getContainer(), 'nbm-names-off');
    // A hidden area no longer covers lines: draw them again.
    drawAllLines(state);
  }

  function buildSidebar(state, aside) {
    var data = state.data;
    var map = state.map;
    aside.innerHTML = '';
    L.DomEvent.disableScrollPropagation(aside);

    // Where the map is: parent maps, then its region, site or location.
    var where = sidebarSection(aside, t('Location'));
    if (data.place.length) {
      var crumbs = L.DomUtil.create('div', 'nbm-crumbs', where);
      data.place.forEach(function (step) {
        var link = L.DomUtil.create('a', '', crumbs);
        link.href = step.url;
        link.textContent = step.label;
        L.DomUtil.create('span', 'text-secondary', crumbs).textContent = ' › ';
      });
      L.DomUtil.create('span', 'fw-bold', crumbs).textContent = data.name;
    } else {
      L.DomUtil.create('div', 'text-secondary small', where).textContent = t('Not assigned to a location.');
    }

    // Background layer of a world map.
    var layerNames = Object.keys(state.baseLayers);
    if (layerNames.length > 1) {
      var background = sidebarSection(aside, t('Background'));
      state.backgroundSection = background;
      var group = L.DomUtil.create('div', 'btn-group btn-group-sm w-100 flex-wrap', background);
      layerNames.forEach(function (name) {
        var button = L.DomUtil.create('button', 'btn btn-outline-primary', group);
        button.type = 'button';
        button.textContent = name;
        if (name === state.baseLayerName) { button.classList.add('active'); }
        L.DomEvent.on(button, 'click', function () {
          setBaseLayer(state, name);
          group.querySelectorAll('.btn').forEach(function (b) { b.classList.toggle('active', b === button); });
        });
      });
    }

    // Filters: one switch per kind of thing on the map, plus device roles
    // and names. What is off is one list of keys (see shownView), kept per
    // map in the browser; until a person changes a switch, the map's own
    // default applies.
    var parts = mapParts(state);
    var hiddenKeys = shownView(state);
    var boxes = {};      // switch per key, to set them all on Reset to Default
    var roleRows = null; // role switches, hidden with the Devices switch
    function isOff(key) { return hiddenKeys.indexOf(key) >= 0; }
    function apply() {
      applyView(state, parts, hiddenKeys);
      Object.keys(boxes).forEach(function (key) { boxes[key].checked = !isOff(key); });
      if (roleRows) { roleRows.classList.toggle('d-none', isOff('device')); }
      var changed = !sameKeys(hiddenKeys, state.data.default_hidden);
      resetButton.classList.toggle('d-none', !changed);
      if (saveButton) { saveButton.classList.toggle('d-none', !changed); }
    }
    function setOff(key, off) {
      hiddenKeys = hiddenKeys.filter(function (k) { return k !== key; });
      if (off) { hiddenKeys.push(key); }
      remember(viewKey(state), JSON.stringify(hiddenKeys));
      apply();
    }
    function addSwitch(container, key, html) {
      var row = L.DomUtil.create('label', 'form-check form-switch mb-1', container);
      var box = L.DomUtil.create('input', 'form-check-input', row);
      box.type = 'checkbox';
      var text = L.DomUtil.create('span', 'form-check-label', row);
      if (typeof html === 'string') { text.innerHTML = html; } else { html(text); }
      L.DomEvent.on(box, 'change', function () { setOff(key, !box.checked); });
      boxes[key] = box;
      return row;
    }
    var present = CATEGORIES.filter(function (c) { return parts.some(function (p) { return p.category === c.key; }); });
    var named = parts.some(function (p) { return p.marker || (p.entry && p.entry.label); });
    var show = sidebarSection(aside, t('Show'));
    present.forEach(function (category) {
      var count = parts.filter(function (p) { return p.category === category.key; }).length;
      addSwitch(show, category.key, '<i class="mdi mdi-' + category.icon + '"></i> ' + category.text +
        ' <span class="text-secondary">' + count + '</span>');
      // Role switches sit under the Devices switch and hide with it.
      if (category.key === 'device') { roleRows = roleSwitches(show); }
    });
    // The names next to markers and areas. Pointing at a pin still shows its name.
    if (named) { addSwitch(show, 'names', '<i class="mdi mdi-format-text"></i> ' + t('Names')); }
    if (!present.length && !named) { show.remove(); }

    // Back to the map's default, and, in the editor for those who may
    // change the map, saving the switches as the default for everyone.
    var actions = L.DomUtil.create('div', 'btn-list mt-2', show);
    var resetButton = L.DomUtil.create('button', 'btn btn-sm btn-outline-secondary', actions);
    resetButton.type = 'button';
    resetButton.textContent = t('Reset to Default');
    resetButton.title = t('Show what this map shows when it opens');
    L.DomEvent.on(resetButton, 'click', function () {
      hiddenKeys = state.data.default_hidden.slice();
      forget(viewKey(state));
      apply();
    });
    var saveButton = null;
    if (state.edit && state.data.can.change_map) {
      saveButton = L.DomUtil.create('button', 'btn btn-sm btn-outline-primary', actions);
      saveButton.type = 'button';
      saveButton.textContent = t('Save as Default');
      saveButton.title = t('Open this map with these switches for everyone');
      L.DomEvent.on(saveButton, 'click', function () {
        var keys = hiddenKeys.slice();
        saveButton.disabled = true;
        api('PATCH', state.data.api.map, { default_hidden: keys }).then(function () {
          state.data.default_hidden = keys;
          // Matches the default now, so later changes to it reach this browser too.
          forget(viewKey(state));
          apply();
        }, failed).then(function () { saveButton.disabled = false; });
      });
    }
    apply();

    // One switch per device role under the Devices switch, when the devices
    // on the map have more than one role.
    function roleSwitches(container) {
      var roles = {};
      parts.forEach(function (part) {
        if (part.category !== 'device') { return; }
        var key = roleKey(part);
        if (!roles[key]) { roles[key] = { key: key, role: part.marker.role, count: 0 }; }
        roles[key].count += 1;
      });
      var list = Object.keys(roles).map(function (key) { return roles[key]; });
      if (list.length < 2) { return null; }
      // By name, with devices whose role is not shown last.
      list.sort(function (a, b) {
        if (!a.role || !b.role) { return a.role ? -1 : 1; }
        return a.role.name.localeCompare(b.role.name);
      });
      var rows = L.DomUtil.create('div', 'nbm-role-filter', container);
      list.forEach(function (entry) {
        addSwitch(rows, entry.key, function (text) {
          // The dot shows the role's own color, chosen by the user in NetBox.
          var dot = L.DomUtil.create('span', 'nbm-dot me-1', text);
          if (entry.role && entry.role.color) { dot.style.backgroundColor = entry.role.color; } else { dot.classList.add('text-bg-secondary'); }
          // The role's icon on the map (role_icons.py), so that a wrong guess is easy to spot.
          if (entry.role && entry.role.icon) {
            L.DomUtil.create('i', 'mdi mdi-' + entry.role.icon + ' text-secondary me-1', text).setAttribute('aria-hidden', 'true');
          }
          text.appendChild(document.createTextNode(entry.role ? entry.role.name : t('Other roles')));
          L.DomUtil.create('span', 'text-secondary ms-1', text).textContent = entry.count;
        });
      });
      return rows;
    }

    // Zooms to a marker or a line and selects it, showing it first if it
    // was filtered out. Some of the map around it stays in sight: world
    // maps zoom a marker to FOCUS_ZOOM and a line no closer than
    // FOCUS_LINE_ZOOM, with a FOCUS_MARGIN margin.
    function focus(part) {
      if (!map.hasLayer(part.layer)) { part.layer.addTo(map); }
      if (part.layer.getLatLng) {
        map.setView(part.layer.getLatLng(), data.image_only ? map.getZoom() : FOCUS_ZOOM);
      } else {
        var margin = map.getSize().multiplyBy(FOCUS_MARGIN);
        map.fitBounds(part.layer.getBounds(), {
          padding: [margin.x, margin.y],
          maxZoom: data.image_only ? map.getMaxZoom() : FOCUS_LINE_ZOOM,
        });
      }
      select(state, part);
    }
    // Clicking the map itself clears the selection.
    map.on('click', function () { select(state, null); });

    // Other maps: submaps, map markers and shapes that open a map.
    var maps = [];
    var seen = {};
    function addMap(text, url) {
      if (!url || seen[url]) { return; }
      seen[url] = true;
      maps.push({ text: text, url: url, icon: 'map' });
    }
    data.submaps.forEach(function (submap) { addMap(submap.name, submap.url); });
    data.markers.forEach(function (marker) { if (marker.map_link) { addMap(marker.label, marker.url); } });
    data.shapes.forEach(function (shape) { if (shape.link_url) { addMap(shape.link_name, shape.link_url); } });
    if (maps.length) { sidebarList(sidebarSection(aside, t('Maps')), maps); }

    // Devices, racks, cables and wireless links on the map: click to zoom in, icon to open.
    [
      { key: 'rack', title: t('Racks') },
      { key: 'device', title: t('Devices') },
      { key: 'cable', title: t('Cables and circuits') },
      { key: 'wireless', title: t('Wireless links') },
    ].forEach(function (group) {
      var members = parts.filter(function (p) { return p.category === group.key; });
      if (!members.length) { return; }
      var section = sidebarSection(aside, group.title + ' (' + members.length + ')');
      var filter = null;
      if (members.length > 8) {
        filter = L.DomUtil.create('input', 'form-control form-control-sm mb-1', section);
        filter.type = 'search';
        filter.placeholder = t('Filter');
      }
      var list = sidebarList(section, members.map(function (part) {
        var item = part.marker || part.shape;
        return {
          text: part.marker ? item.label : (item.label || item.route_name),
          url: part.marker ? item.url : item.route_url,
          dot: item.status,
          // Markers use the pin's own color, so a device's dot shows its role.
          dotColor: part.marker ? markerColor(item) : null,
          onClick: function () { focus(part); },
        };
      }).sort(function (a, b) { return a.text.localeCompare(b.text); }));
      if (filter) {
        L.DomEvent.on(filter, 'input', function () {
          var text = filter.value.toLowerCase();
          list.childNodes.forEach(function (row) { row.classList.toggle('d-none', row.nbmText.indexOf(text) < 0); });
        });
      }
    });
  }

  // A button on the map that shows or hides the sidebar.
  function sidebarToggle(state, aside) {
    var map = state.map;
    function set(open) {
      aside.classList.toggle('d-none', !open);
      remember('sidebar', open ? 'open' : 'closed');
      map.invalidateSize();
    }
    set(remembered('sidebar') !== 'closed');
    var Control = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        var bar = L.DomUtil.create('div', 'leaflet-bar');
        var button = L.DomUtil.create('a', 'nbm-fit', bar);
        button.href = '#';
        button.title = t('Show or hide the side panel');
        button.setAttribute('role', 'button');
        button.innerHTML = '<i class="mdi mdi-dock-right"></i>';
        L.DomEvent.disableClickPropagation(button);
        L.DomEvent.on(button, 'click', function (event) {
          L.DomEvent.preventDefault(event);
          set(aside.classList.contains('d-none'));
        });
        return bar;
      },
    });
    new Control().addTo(map);
  }

  //
  // Editor
  //

  function startEditor(state, toolbar) {
    var map = state.map;
    var data = state.data;
    var hint = toolbar ? toolbar.querySelector('[data-nbm-hint]') : null;

    function say(text) { if (hint) { hint.textContent = text || ''; } }
    function reload() { window.location.reload(); }

    // Delete and reshape links in shape popups, Delete in marker popups,
    // and "Reset label position" in marker and shape popups ('m' or 's'
    // and the id).
    map.on('popupopen', function (event) {
      var removeMarker = event.popup.getElement().querySelector('[data-nbm-delete-marker]');
      if (removeMarker) {
        removeMarker.addEventListener('click', function (click) {
          click.preventDefault();
          map.closePopup();
          askFirst(t('Delete this marker? The object itself stays in NetBox.'), t('Delete Marker'), function () {
            api('DELETE', data.api.markers + removeMarker.getAttribute('data-nbm-delete-marker') + '/').then(reload, failed);
          });
        });
      }
      var reset = event.popup.getElement().querySelector('[data-nbm-reset-label]');
      if (reset) {
        reset.addEventListener('click', function (click) {
          click.preventDefault();
          map.closePopup();
          var key = reset.getAttribute('data-nbm-reset-label');
          var id = key.slice(1);
          if (key[0] === 'm' && state.markers[id]) { state.markers[id].nbmResetLabel(); }
          if (key[0] === 's' && state.shapes[id]) { state.shapes[id].resetLabel(); }
        });
      }
      var reshape = event.popup.getElement().querySelector('[data-nbm-reshape]');
      if (reshape) {
        reshape.addEventListener('click', function (click) {
          click.preventDefault();
          map.closePopup();
          startReshape(state, state.shapes[reshape.getAttribute('data-nbm-reshape')], say);
        });
      }
      var link = event.popup.getElement().querySelector('[data-nbm-delete-shape]');
      if (!link) { return; }
      link.addEventListener('click', function (click) {
        click.preventDefault();
        askFirst(t('Delete this shape?'), t('Delete Shape'), function () {
          api('DELETE', data.api.shapes + link.getAttribute('data-nbm-delete-shape') + '/').then(reload, failed);
        });
      });
    });

    // Overlay handles: drag a corner to stretch, the middle to move.
    if (data.can.change_overlay) {
      Object.keys(state.overlays).forEach(function (id) {
        var overlay = state.overlays[id];
        var b = overlay.layer.getBounds();
        var sw = L.marker(b.getSouthWest(), { draggable: true, icon: handleIcon('corner') }).addTo(map);
        var ne = L.marker(b.getNorthEast(), { draggable: true, icon: handleIcon('corner') }).addTo(map);
        var middle = L.marker(b.getCenter(), { draggable: true, icon: handleIcon('move') }).addTo(map);
        middle.bindTooltip(t('{name}: drag to move', { name: escapeHtml(overlay.data.name) }), { direction: 'top' });
        var moveFrom = null;

        function redraw() {
          var nb = L.latLngBounds(sw.getLatLng(), ne.getLatLng());
          overlay.layer.setBounds(nb);
          middle.setLatLng(nb.getCenter());
        }
        function save() {
          var nb = overlay.layer.getBounds();
          api('PATCH', data.api.overlays + id + '/', {
            x_min: nb.getWest(), y_min: nb.getSouth(), x_max: nb.getEast(), y_max: nb.getNorth(),
          }).catch(failed);
        }
        sw.on('drag', redraw).on('dragend', save);
        ne.on('drag', redraw).on('dragend', save);
        middle.on('dragstart', function () { moveFrom = middle.getLatLng(); });
        middle.on('drag', function () {
          var now = middle.getLatLng();
          var dLat = now.lat - moveFrom.lat;
          var dLng = now.lng - moveFrom.lng;
          moveFrom = now;
          sw.setLatLng([sw.getLatLng().lat + dLat, sw.getLatLng().lng + dLng]);
          ne.setLatLng([ne.getLatLng().lat + dLat, ne.getLatLng().lng + dLng]);
          overlay.layer.setBounds(L.latLngBounds(sw.getLatLng(), ne.getLatLng()));
        });
        middle.on('dragend', save);
      });
    }

    if (data.can.add_marker) { startContextMenu(state); }

    // Discard (next to Done) puts the map back as it was when editing
    // started. Ask first when anything was saved, on this page or on an
    // earlier one in the same edit session (data-nbm-changed, from the server).
    var discard = document.querySelector('[data-nbm-discard]');
    if (discard) {
      discard.addEventListener('click', function (click) {
        var changed = savedChanges || discard.hasAttribute('data-nbm-changed');
        // nbmSure: the user agreed, and this is the click repeated below.
        if (!changed || discard.nbmSure) { return; }
        click.preventDefault();
        askFirst(t('Discard all changes that you made since you started editing?'), t('Discard Changes'), function () {
          discard.nbmSure = true;
          discard.click();
        });
      });
    }

    if (!toolbar) { return; }

    // Start view: save what is on screen now, or go back to fitting everything.
    var setView = toolbar.querySelector('[data-nbm-set-view]');
    if (setView) {
      setView.addEventListener('click', function () {
        var center = fromLatLng(map.getCenter());
        api('PATCH', data.api.map, { default_x: center.x, default_y: center.y, default_zoom: map.getZoom() })
          .then(function () { say(t('The map now opens at this view.')); }, failed);
      });
    }
    var clearView = toolbar.querySelector('[data-nbm-clear-view]');
    if (clearView) {
      clearView.addEventListener('click', function () {
        api('PATCH', data.api.map, { default_x: null, default_y: null, default_zoom: null })
          .then(function () { say(t('The map now opens with all objects visible.')); }, failed);
      });
    }

    // Turning the map: saved, then the page is drawn again with the new angle.
    var rotation = toolbar.querySelector('[data-nbm-rotation]');
    if (rotation) {
      rotation.addEventListener('change', function () {
        var degrees = parseFloat(rotation.value);
        if (isNaN(degrees)) { return; }
        api('PATCH', data.api.map, { rotation: degrees }).then(reload, failed);
      });
    }

    // Delete buttons, one per overlay. The image file goes with it (signals.py).
    toolbar.querySelectorAll('[data-nbm-delete-overlay]').forEach(function (button) {
      button.addEventListener('click', function () {
        askFirst(t('Delete this image?'), t('Delete Image'), function () {
          api('DELETE', data.api.overlays + button.getAttribute('data-nbm-delete-overlay') + '/').then(reload, failed);
        });
      });
    });

    // Opacity sliders, one per overlay.
    toolbar.querySelectorAll('[data-nbm-opacity]').forEach(function (slider) {
      var id = slider.getAttribute('data-nbm-opacity');
      slider.addEventListener('input', function () {
        if (state.overlays[id]) { state.overlays[id].layer.setOpacity(slider.value / 100); }
      });
      slider.addEventListener('change', function () {
        api('PATCH', data.api.overlays + id + '/', { opacity: parseInt(slider.value, 10) }).catch(failed);
      });
    });

    // Place an overlay that has no corners yet over the middle of the view.
    toolbar.querySelectorAll('[data-nbm-place-overlay]').forEach(function (button) {
      button.addEventListener('click', function () {
        var view = map.getBounds();
        var center = view.getCenter();
        var halfLat = (view.getNorth() - view.getSouth()) / 4;
        var halfLng = (view.getEast() - view.getWest()) / 4;
        api('PATCH', data.api.overlays + button.getAttribute('data-nbm-place-overlay') + '/', {
          x_min: center.lng - halfLng, y_min: center.lat - halfLat,
          x_max: center.lng + halfLng, y_max: center.lat + halfLat,
        }).then(reload, failed);
      });
    });

    // Tools that take clicks on the map: placing a marker, adding one, drawing.
    var drawing = null;   // { kind, points, anchors, preview, cursor }

    function stopTool() {
      if (state.tool && state.tool.stop) { state.tool.stop(); }
      state.tool = null;
      if (drawing && drawing.preview) { map.removeLayer(drawing.preview); }
      drawing = null;
      map.getContainer().style.cursor = '';
      L.DomUtil.removeClass(map.getContainer(), 'nbm-tool-on');
      map.doubleClickZoom.enable();
      map.boxZoom.enable();
      toolbar.querySelectorAll('[data-nbm-finish], [data-nbm-undo]').forEach(function (b) { b.classList.add('d-none'); });
      say('');
    }

    function startTool(tool, text) {
      stopTool();
      state.tool = tool;
      map.getContainer().style.cursor = 'crosshair';
      // Clicks go to the map, not to shapes already on it (see map.css).
      L.DomUtil.addClass(map.getContainer(), 'nbm-tool-on');
      say(text + ' ' + t('Press Esc to cancel.'));
    }

    // Lining up background layers: while "Align" is on, dragging the map
    // moves the background shown, to match the others (satellite photos and
    // street maps often differ by a few meters). Saved for this map.
    if (data.can.change_map && state.backgroundSection) {
      var row = L.DomUtil.create('div', 'd-flex align-items-center flex-wrap gap-2 mt-2', state.backgroundSection);
      var lineUp = L.DomUtil.create('button', 'btn btn-sm btn-outline-secondary', row);
      lineUp.type = 'button';
      lineUp.innerHTML = '<i class="mdi mdi-arrow-all"></i> ' + t('Align');
      lineUp.title = t('Drag the map to align this background with the other backgrounds');
      var resetOffset = L.DomUtil.create('button', 'btn btn-sm btn-ghost-secondary', row);
      resetOffset.type = 'button';
      resetOffset.textContent = t('Reset');
      var readout = L.DomUtil.create('span', 'small text-secondary', row);
      data.layer_offsets = data.layer_offsets || {};
      var offsetOf = function () { return data.layer_offsets[state.baseLayerName] || [0, 0]; };
      var describe = function () {
        var o = offsetOf();
        var moved = o[0] || o[1];
        readout.textContent = moved
          ? t(o[0] < 0 ? '{meters} m west' : '{meters} m east', { meters: Math.abs(o[0]).toFixed(1) }) + ', ' +
            t(o[1] < 0 ? '{meters} m south' : '{meters} m north', { meters: Math.abs(o[1]).toFixed(1) })
          : '';
        resetOffset.classList.toggle('d-none', !moved);
      };
      var saveOffsets = function () { api('PATCH', data.api.map, { layer_offsets: data.layer_offsets }).catch(failed); };
      state.onBaseLayer = describe;
      describe();
      L.DomEvent.on(lineUp, 'click', function () {
        if (state.tool && state.tool.align) { stopTool(); return; }
        startTool({ align: true, stop: function () {
          map.dragging.enable();
          lineUp.classList.remove('active');
        } }, t('Drag the map to move the background "{name}". Click Align again when you are done.', { name: state.baseLayerName }));
        map.dragging.disable();
        map.getContainer().style.cursor = 'move';
        lineUp.classList.add('active');
      });
      L.DomEvent.on(resetOffset, 'click', function () {
        delete data.layer_offsets[state.baseLayerName];
        state.baseLayer.setOffset(null);
        describe();
        saveOffsets();
      });
      map.on('mousedown', function (event) {
        if (!state.tool || !state.tool.align || !state.baseLayer) { return; }
        var name = state.baseLayerName;
        var layer = state.baseLayer;
        var from = event.latlng;
        var start = offsetOf().slice();
        var metersPerLng = 111320 * Math.cos(from.lat * Math.PI / 180);
        function move(e) {
          var now = map.mouseEventToLatLng(e);
          var offset = [
            Math.round((start[0] + (now.lng - from.lng) * metersPerLng) * 100) / 100,
            Math.round((start[1] + (now.lat - from.lat) * 111320) * 100) / 100,
          ];
          data.layer_offsets[name] = offset;
          layer.setOffset(offset);
          describe();
        }
        function up() {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          saveOffsets();
        }
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    }

    toolbar.querySelectorAll('[data-nbm-place-marker]').forEach(function (button) {
      button.addEventListener('click', function () {
        startTool({ place: button.getAttribute('data-nbm-place-marker') }, t('Click the position for "{name}".', { name: button.getAttribute('data-nbm-name') }));
      });
    });

    var addMarker = toolbar.querySelector('[data-nbm-add-marker]');
    if (addMarker) {
      addMarker.addEventListener('click', function () {
        startTool({ add: true }, t('Click the position for the new marker.'));
      });
    }

    toolbar.querySelectorAll('[data-nbm-draw]').forEach(function (button) {
      button.addEventListener('click', function () {
        var kind = button.getAttribute('data-nbm-draw');
        startTool({ draw: kind }, {
          circle: t('Click the center, then a point on the edge.'),
          junction: t('Click the position for the junction, for example a manhole, cable well or pole.'),
        }[kind] || t('Click each point of the line, and then click Finish or double-click the last point. If you click a marker or a junction, the line is connected to it.') + ' ' +
          t('Lines that are almost horizontal or vertical become straight. Hold Shift to always do this, or Alt to never do this.'));
        drawing = { kind: kind, points: [], anchors: [], preview: null, cursor: null };
        map.doubleClickZoom.disable();
        // Shift + click lines a point up (alignPoint), not zooms to a box.
        map.boxZoom.disable();
        if (kind !== 'circle' && kind !== 'junction') {
          toolbar.querySelectorAll('[data-nbm-finish], [data-nbm-undo]').forEach(function (b) { b.classList.remove('d-none'); });
        }
      });
    });

    // Asked when a new shape is saved, by kind.
    var LABEL_PROMPTS = {
      area: t('Label for the area (optional):'),
      line: t('Label for the line (optional):'),
      circle: t('Label for the circle (optional):'),
      junction: t('Label for the junction (optional):'),
    };

    function saveShape(kind, points, radius, ends, smooth) {
      var label = window.prompt(LABEL_PROMPTS[kind] || t('Label (optional):'), '');
      if (label === null) { stopTool(); return; }
      api('POST', data.api.shapes, {
        map: data.id, kind: kind, label: label, points: points, radius: radius, ends: ends || {}, smooth: smooth || [],
      }).then(reload, failed);
    }

    // What the line's points are attached to, for the API.
    function drawnEnds() {
      var ends = {};
      var count = drawing.anchors.length;
      drawing.anchors.forEach(function (anchor, i) {
        if (anchor) { setAnchor(ends, i, count, anchor); }
      });
      return ends;
    }

    function finishDrawing() {
      if (!drawing) { return; }
      // A double-click adds its point twice; drop repeats (and their anchors).
      var keep = drawing.points.map(function (p, i, all) { return i === 0 || !p.equals(all[i - 1]); });
      drawing.points = drawing.points.filter(function (p, i) { return keep[i]; });
      drawing.anchors = drawing.anchors.filter(function (a, i) { return keep[i]; });
      var least = drawing.kind === 'area' ? 3 : 2;
      if (drawing.points.length < least) {
        say(tooFewPoints(drawing.kind));
        return;
      }
      var points = drawing.points.map(function (p) { return [p.lng, p.lat]; });
      if (drawing.kind === 'area') {
        saveShape('area', points);
        return;
      }
      // Between anchors other lines already use, the new line takes their
      // path. Not a wireless link: it goes straight through the air, as clicked.
      var line = { points: drawing.points.slice(), ends: drawnEnds(), smooth: [] };
      if (drawing.kind !== 'wireless') { line = adoptPaths(state, line); }
      points = line.points.map(function (p) { return [p.lng, p.lat]; });
      if (drawing.kind === 'cable' || drawing.kind === 'wireless') {
        // A cable route is a line tied to a cable, bundle or circuit; a
        // wireless one to a wireless link.
        state.tool = null;
        say(drawing.kind === 'wireless' ? t('Select the wireless link.') : t('Select what this route is for.'));
        pickRoute(state, drawing.points[drawing.points.length - 1], function (type, id) {
          api('POST', data.api.shapes, {
            map: data.id, kind: 'line', points: points, object_type: type, object_id: id, ends: line.ends, smooth: line.smooth,
          }).then(reload, failed);
        }, stopTool, routeEndObjects(state, line.ends), drawing.kind === 'wireless' ? WIRELESS_KINDS : CABLE_KINDS);
        return;
      }
      saveShape('line', points, null, line.ends, line.smooth);
    }

    toolbar.querySelectorAll('[data-nbm-finish]').forEach(function (button) {
      button.addEventListener('click', finishDrawing);
    });

    // Cables NetBox has between racks on the map, offered as lines.
    toolbar.querySelectorAll('[data-nbm-suggest-cables]').forEach(function (button) {
      button.addEventListener('click', function () { suggestCables(state); });
    });

    // Take back the last point while drawing.
    function undoPoint() {
      if (!drawing || !drawing.points.length) { return; }
      drawing.points.pop();
      drawing.anchors.pop();
      redrawPreview();
    }
    toolbar.querySelectorAll('[data-nbm-undo]').forEach(function (button) {
      button.addEventListener('click', undoPoint);
    });

    // The shape so far, plus where the next click would go (dashed).
    function redrawPreview() {
      if (drawing.preview) { map.removeLayer(drawing.preview); }
      var style = { color: 'var(--tblr-primary)', dashArray: '4 4', weight: 2, interactive: false, pane: 'nbmJunctions' };
      var points = drawing.points.slice();
      if (drawing.cursor) { points.push(drawing.cursor.latlng); }
      var preview = L.layerGroup();
      if (drawing.kind === 'circle') {
        if (drawing.points.length && drawing.cursor) {
          var center = drawing.points[0];
          new (state.data.rotation ? TurnedCircle : L.Circle)(center, L.Util.extend({ radius: circleRadius(center, drawing.cursor.latlng) }, style)).addTo(preview);
        }
      } else if (points.length > 1) {
        (drawing.kind === 'area' && points.length > 2 ? L.polygon(points, style) : L.polyline(points, style)).addTo(preview);
      }
      // Lines showing what the next point lines up with.
      if (drawing.cursor) { showGuides(preview, drawing.cursor.guides || []); }
      // A ring where the next point snaps to a marker or an outline.
      if (drawing.cursor && drawing.cursor.anchor) {
        L.circleMarker(drawing.cursor.latlng, { radius: 9, color: 'var(--tblr-primary)', weight: 3, fill: false, interactive: false, pane: 'nbmJunctions' }).addTo(preview);
      }
      drawing.preview = preview.addTo(map);
    }

    // Meters on a world map, map units (pixels) on an image-only one.
    function circleRadius(center, edge) {
      return data.image_only ? Math.hypot(edge.lat - center.lat, edge.lng - center.lng) : map.distance(center, edge);
    }

    // Where a click goes while drawing a line or cable: onto a marker or
    // junction near the mouse, or onto the outline of an area or circle,
    // which then holds that point of the line ("anchor", see snapTarget).
    // Anywhere else, lined up across or up and down with the point before
    // (and, for an area, the first point) when nearly so (alignPoint), or
    // just where it is.
    function snapped(event) {
      var free = { latlng: event.latlng, anchor: null, guides: [] };
      if (!drawing || drawing.kind === 'circle' || drawing.kind === 'junction') { return free; }
      var isLine = drawing.kind === 'line' || drawing.kind === 'cable' || drawing.kind === 'wireless';
      var target = isLine && snapTarget(state, event.containerPoint);
      if (target) { return L.Util.extend(target, { guides: [] }); }
      var points = drawing.points;
      var neighbors = points.length ? [points[points.length - 1]] : [];
      if (drawing.kind === 'area' && points.length > 1) { neighbors.push(points[0]); }
      var aligned = alignPoint(map, event.latlng, neighbors, event.originalEvent);
      return { latlng: aligned.latlng, anchor: null, guides: aligned.guides };
    }

    map.on('mousemove', function (event) {
      if (!drawing || !state.tool || !state.tool.draw) { return; }
      drawing.cursor = snapped(event);
      redrawPreview();
    });

    map.on('click', function (event) {
      var tool = state.tool;
      if (!tool) { return; }
      var point = fromLatLng(event.latlng);
      if (tool.place) {
        api('PATCH', data.api.markers + tool.place + '/', point).then(reload, failed);
        stopTool();
      } else if (tool.add) {
        // The same menu as a right-click. Opened after this click is over,
        // because a click on the map closes the menu.
        stopTool();
        setTimeout(function () { state.openAddMenu(event.containerPoint, event.latlng); }, 0);
      } else if (tool.draw === 'junction') {
        saveShape('junction', [[event.latlng.lng, event.latlng.lat]]);
      } else if (tool.draw === 'circle') {
        drawing.points.push(event.latlng);
        if (drawing.points.length === 2) {
          var center = drawing.points[0];
          saveShape('circle', [[center.lng, center.lat]], circleRadius(center, event.latlng));
        }
      } else if (tool.draw) {
        var at = snapped(event);
        drawing.points.push(at.latlng);
        drawing.anchors.push(at.anchor);
        redrawPreview();
      }
    });

    map.on('dblclick', function () {
      if (state.tool && state.tool.draw && state.tool.draw !== 'circle' && state.tool.draw !== 'junction') { finishDrawing(); }
    });

    // Whether Ctrl (or Cmd) is held, for curving lines while dragging.
    document.addEventListener('keydown', function (event) { if (event.ctrlKey || event.metaKey) { state.ctrlDown = true; } });
    document.addEventListener('keyup', function (event) { state.ctrlDown = event.ctrlKey || event.metaKey; });
    window.addEventListener('blur', function () { state.ctrlDown = false; });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.tool) { stopTool(); }
      var typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName);
      if (drawing && !typing && (event.key === 'Backspace' || ((event.ctrlKey || event.metaKey) && event.key === 'z'))) {
        event.preventDefault();
        undoPoint();
      }
    });
  }

  //
  // Reshaping a drawn shape: drag its points, drag a midpoint to add one,
  // right-click a point to remove it. A circle has a center and an edge
  // handle. Every change is saved when the drag ends.
  //

  function startReshape(state, shape, say) {
    var map = state.map;
    var data = state.data;
    if (state.reshaping) { state.reshaping(); }
    var handles = [];
    var layer = shape.layer;
    var kind = shape.data.kind;

    // Lines showing what a dragged point lines up with (alignPoint).
    var guides = L.layerGroup().addTo(map);
    function clear() {
      handles.forEach(function (h) { map.removeLayer(h); });
      handles = [];
      guides.clearLayers();
    }
    function stop() {
      clear();
      map.removeLayer(guides);
      state.reshaping = null;
      map.off('click', stop);
      say('');
    }
    state.reshaping = stop;
    map.on('click', stop);
    var help = {
      circle: t('Drag the center to move the circle, or drag the handle on the edge to change its size. Click the map when you are done.'),
      junction: t('Drag the junction to move it. Lines that go through it also move. Click the map when you are done.'),
      line: t('Drag a point to move it. Drag an end to another marker or junction to connect it. Drag a small point in the middle of a line to add a corner. Hold Ctrl while you drag to curve the whole line. Right-click a point to delete it. Click the map when you are done.'),
    }[kind] || t('Drag a point to move it. Drag a small point in the middle of a line to add a new point. Right-click a point to delete it. Click the map when you are done.');
    if (kind === 'line' || kind === 'area') {
      help += ' ' + t('Lines that are almost horizontal or vertical become straight. Hold Shift to always do this, or Alt to never do this.');
    }
    say(help);

    function handle(latlng, small) {
      // Above markers, so a line's end on a device can still be picked up.
      var h = L.marker(latlng, { draggable: true, icon: handleIcon(small ? 'mid' : 'corner'), zIndexOffset: 2000 }).addTo(map);
      handles.push(h);
      return h;
    }

    function save(fields) {
      api('PATCH', data.api.shapes + shape.data.id + '/', fields).catch(failed);
    }

    if (kind === 'junction') {
      var spot = handle(layer.getLatLng());
      spot.on('drag', function () {
        layer.setLatLng(spot.getLatLng());
        followAnchor(state, 's' + shape.data.id, spot.getLatLng());
      });
      // NetBox moves the lines through it the same way when it is saved.
      spot.on('dragend', function () {
        var c = fromLatLng(layer.getLatLng());
        save({ points: [[c.x, c.y]] });
      });
      return;
    }

    if (kind === 'circle') {
      var center = handle(layer.getLatLng());
      var edgeAt = function () {
        var c = layer.getLatLng();
        return data.image_only ? L.latLng(c.lat, c.lng + layer.getRadius()) : L.latLng(c.lat, layer.getBounds().getEast());
      };
      var edge = handle(edgeAt(), true);
      center.on('drag', function () { layer.setLatLng(center.getLatLng()); edge.setLatLng(edgeAt()); });
      center.on('dragend', function () {
        var c = fromLatLng(layer.getLatLng());
        save({ points: [[c.x, c.y]] });
      });
      edge.on('drag', function () {
        var c = layer.getLatLng();
        var e = edge.getLatLng();
        layer.setRadius(data.image_only ? Math.hypot(e.lat - c.lat, e.lng - c.lng) : map.distance(c, e));
      });
      edge.on('dragend', function () { save({ radius: layer.getRadius() }); });
      return;
    }

    var closed = kind === 'area';
    var least = closed ? 3 : 2;
    // What a line's points are attached to; kept in step as points change.
    var ends = kind === 'line' ? (shape.data.ends = shape.data.ends || {}) : null;
    var isLine = kind === 'line';
    // Ctrl (or Cmd) held while dragging curves the whole line.
    function curveAll(event) {
      var original = event && event.originalEvent;
      if (!isLine || !(state.ctrlDown || (original && (original.ctrlKey || original.metaKey)))) { return; }
      shape.data.smooth = allInner(latlngs().length);
    }

    function latlngs() {
      var points = layer.getLatLngs();
      return closed ? points[0] : points;
    }
    function apply(points) { layer.setLatLngs(points); }
    function savePoints() {
      var fields = { points: latlngs().map(function (p) { return [p.lng, p.lat]; }) };
      if (!isLine) { save(fields); return; }
      fields.ends = ends;
      fields.smooth = shape.data.smooth || [];
      relayout(state);
      save(fields);
      // Lines between the same two anchors take the same path.
      shareSpans(state, shape).forEach(function (other) {
        api('PATCH', data.api.shapes + other.data.id + '/', {
          points: other.layer.getLatLngs().map(function (p) { return [p.lng, p.lat]; }),
          ends: other.data.ends, smooth: other.data.smooth,
        }).catch(failed);
      });
      ends = shape.data.ends;
    }

    // Where a dragged handle goes. A line's point goes onto a marker,
    // junction or outline near it (snapTarget) before anything else, with a
    // ring to show it; otherwise it lines up with its neighbors
    // (alignPoint). Alt places it freely. Moves the handle and returns
    // {latlng, target}: target is what the point attaches to, or null.
    function aligned(h, neighbors, event) {
      var original = event && event.originalEvent;
      guides.clearLayers();
      var target = ends && !(original && original.altKey) && snapTarget(state, map.latLngToContainerPoint(h.getLatLng()));
      if (target) {
        h.setLatLng(target.latlng);
        L.circleMarker(target.latlng, { radius: 9, color: 'var(--tblr-primary)', weight: 3, fill: false, interactive: false, pane: 'nbmJunctions' }).addTo(guides);
        return { latlng: target.latlng, target: target };
      }
      var result = alignPoint(map, h.getLatLng(), neighbors, original);
      showGuides(guides, result.guides);
      if (result.guides.length) { h.setLatLng(result.latlng); }
      return { latlng: result.latlng, target: null };
    }

    function build() {
      clear();
      var points = latlngs().slice();
      var count = points.length;
      points.forEach(function (point, i) {
        var h = handle(point);
        // The points before and after this one (an area's wrap around).
        var neighbors = [];
        if (i > 0 || closed) { neighbors.push(points[(i - 1 + count) % count]); }
        if (i < count - 1 || closed) { neighbors.push(points[(i + 1) % count]); }
        // What the point snapped to during the last drag step, if anything.
        var dropTarget = null;
        h.on('drag', function (event) {
          var now = latlngs().slice();
          var at = aligned(h, neighbors, event);
          now[i] = at.latlng;
          dropTarget = at.target;
          curveAll(event);
          apply(now);
        });
        h.on('dragend', function () {
          guides.clearLayers();
          if (ends) {
            // A line's point attaches to what it is dropped on, or comes loose.
            var now = latlngs().slice();
            if (dropTarget) { now[i] = dropTarget.latlng; }
            setAnchor(ends, i, now.length, dropTarget ? dropTarget.anchor : null);
            apply(now);
            dropTarget = null;
          }
          savePoints();
          build();
        });
        h.on('contextmenu', function (event) {
          L.DomEvent.stop(event);
          var now = latlngs().slice();
          if (now.length <= least) { say(tooFewPoints(kind)); return; }
          now.splice(i, 1);
          if (ends) {
            shiftAnchors(ends, i, -1, now.length);
            shape.data.smooth = shiftIndexes(shape.data.smooth, i, -1).filter(function (j) { return j > 0 && j < now.length - 1; });
          }
          apply(now);
          savePoints();
          build();
        });
      });
      // Midpoints: drag one to add a point between two others.
      var segments = closed ? points.length : points.length - 1;
      for (var i = 0; i < segments; i++) {
        (function (i) {
          var a = points[i];
          var b = points[(i + 1) % points.length];
          // On a curve, halfway along the curved piece.
          var at = L.latLng((a.lat + b.lat) / 2, (a.lng + b.lng) / 2);
          if (shape.path && shape.path.index[i + 1] - shape.path.index[i] > 1) {
            at = shape.path.latlngs[Math.round((shape.path.index[i] + shape.path.index[i + 1]) / 2)];
          }
          var mid = handle(at, true);
          // The new point is a sharp turn; with Ctrl held the whole line curves.
          mid.on('dragstart', function () {
            if (!ends) { return; }
            shiftAnchors(ends, i + 1, 1, points.length + 1);
            shape.data.smooth = shiftIndexes(shape.data.smooth, i + 1, 1);
          });
          mid.on('drag', function (event) {
            var now = points.slice();
            now.splice(i + 1, 0, aligned(mid, [a, b], event));
            curveAll(event);
            apply(now);
          });
          mid.on('dragend', function () { guides.clearLayers(); savePoints(); build(); });
        })(i);
      }
    }
    build();
  }

  //
  // Right-click menu: add a device, rack, map link or text label at that spot
  //

  // The filter last chosen in each search list (by source URL), for this page.
  var searchFilters = {};

  // A search box over one of data.search's sources (NetBox's REST API),
  // listing matches. Objects for which taken('app.model:id') is true are
  // shown but can't be picked; pick(object, type) gets the chosen one.
  // An object's `detail`, when the source gives one (the cable search
  // does: cable name and where its ends are), shows as a second line.
  // A source with `filters` (the cable search: type of end) gets a select
  // under the search box; the choice is kept for the next search.
  function searchList(box, source, what, taken, pick) {
    box.innerHTML = '<input type="search" class="form-control form-control-sm" placeholder="' + escapeHtml(what) + '">' +
      (source.filters ? '<select class="form-select form-select-sm mt-1 nbm-filter"></select>' : '') +
      '<div class="nbm-results list-group list-group-flush mt-1"></div>';
    var input = box.querySelector('input');
    var filter = box.querySelector('.nbm-filter');
    var results = box.querySelector('.nbm-results');
    var timer = null;
    if (filter) {
      [{ value: '', label: t('All types') }].concat(source.filters).forEach(function (choice) {
        var option = document.createElement('option');
        option.value = choice.value;
        option.textContent = choice.label;
        filter.appendChild(option);
      });
      filter.value = searchFilters[source.url] || '';
      filter.addEventListener('change', function () { searchFilters[source.url] = filter.value; load(); });
    }

    // One button in the list. `elsewhere`: found outside the map's place,
    // so its site and location are shown under the name.
    function item(obj, elsewhere) {
      var placed = taken(source.type + ':' + obj.id);
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'list-group-item list-group-item-action py-1 px-2';
      button.disabled = placed;
      button.textContent = placed ? t('{name} (on this map)', { name: obj.display }) : obj.display;
      if (obj.suggested) {
        // The cable search's guess: runs between what the route connects.
        var badge = document.createElement('span');
        badge.className = 'badge text-bg-success ms-1';
        badge.textContent = t('Suggested');
        button.appendChild(badge);
      }
      var detail = obj.detail;
      if (elsewhere) {
        detail = [obj.site, obj.location].filter(Boolean).map(function (o) { return o.display; }).join(' / ');
      }
      if (detail) {
        var line = document.createElement('div');
        line.className = 'small text-secondary';
        line.textContent = detail;
        button.appendChild(line);
      }
      button.addEventListener('click', function () { pick(obj, source.type); });
      return button;
    }

    // A gray heading between the map's own objects and the others.
    function heading(text) {
      var line = document.createElement('div');
      line.className = 'small text-secondary px-2 pt-2 pb-1';
      line.textContent = text;
      return line;
    }

    // Devices and racks in the map's place (source.groups) come first.
    // With nothing typed, only those are listed; a search also finds the
    // others, under source.other_heading.
    function load() {
      var query = input.value.trim();
      var url = source.url + (source.url.indexOf('?') < 0 ? '?' : '&') + 'limit=12&q=' + encodeURIComponent(query);
      if (filter && filter.value) { url += '&end=' + encodeURIComponent(filter.value); }
      (source.near || []).forEach(function (object) { url += '&near=' + encodeURIComponent(object); });
      var groups = source.groups || [];
      var requests = groups.length
        ? groups.map(function (group) { return api('GET', url + '&brief=1&' + group.filter); })
        : [api('GET', url + '&brief=1')];
      if (groups.length && query) {
        requests.push(api('GET', url + '&fields=id,display,site,location'));
      }
      Promise.all(requests).then(function (answers) {
        var seen = {};
        var shown = 0;
        results.innerHTML = '';
        answers.forEach(function (answer, i) {
          var fresh = answer.results.filter(function (obj) { return !seen[obj.id]; });
          fresh.forEach(function (obj) { seen[obj.id] = true; });
          if (!fresh.length) { return; }
          var elsewhere = groups.length > 0 && i === groups.length;
          var title = elsewhere ? source.other_heading : (groups[i] && groups[i].heading);
          if (title) { results.appendChild(heading(title)); }
          fresh.forEach(function (obj) { results.appendChild(item(obj, elsewhere)); });
          shown += fresh.length;
        });
        if (!shown) {
          var empty = groups.length && !query ? source.empty : t('No results found');
          results.innerHTML = '<div class="text-secondary small p-1">' + escapeHtml(empty) + '</div>';
        }
      }).catch(failed);
    }
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(load, 250); });
    input.focus();
    load();
  }

  // A "Back" button at the top of a menu whose content was replaced (a
  // search or a form), to go back to the first choice.
  function backButton(box, back) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-sm btn-ghost-secondary w-100 text-start mb-1';
    button.innerHTML = '<i class="mdi mdi-arrow-left"></i> ' + t('Back');
    button.addEventListener('click', function (click) { L.DomEvent.stop(click); back(); });
    box.insertBefore(button, box.firstChild);
  }

  // A small menu on the map at containerPoint. Clicks and scrolling inside
  // it don't reach the map.
  function mapMenu(map, containerPoint) {
    var menu = L.DomUtil.create('div', 'nbm-menu card shadow p-1', map.getContainer());
    menu.style.left = containerPoint.x + 'px';
    menu.style.top = containerPoint.y + 'px';
    L.DomEvent.disableClickPropagation(menu);
    L.DomEvent.disableScrollPropagation(menu);
    return menu;
  }

  // What a drawn route can be tied to: the Cable tool's choices and the
  // Wireless tool's. `near`: the search suggests objects between the
  // markers the line is drawn between (routeEndObjects()).
  var CABLE_KINDS = [
    { kind: 'cable', text: t('Cable'), search: t('Search cables'), icon: 'cable-data', near: true },
    { kind: 'cablebundle', text: t('Cable bundle'), search: t('Search cable bundles'), icon: 'cable-data' },
    { kind: 'circuit', text: t('Circuit'), search: t('Search circuits'), icon: 'transit-connection-variant' },
  ];
  var WIRELESS_KINDS = [
    { kind: 'wirelesslink', text: t('Wireless link'), search: t('Search wireless links'), icon: 'wifi', near: true },
  ];

  // The NetBox objects ('app.model:id') of the markers a drawn route starts
  // and ends on, such as two racks. The cable and wireless link searches
  // suggest what runs between them first.
  function routeEndObjects(state, ends) {
    return [ends.start, ends.end].map(function (anchor) {
      var layer = anchor && anchor.marker !== undefined ? state.markers[anchor.marker] : null;
      return layer && layer.nbmData ? layer.nbmData.object : null;
    }).filter(Boolean);
  }

  // Asks which of `kinds` (CABLE_KINDS or WIRELESS_KINDS) a drawn route
  // belongs to. Calls pick(type, id) with the choice, or cancel() when the
  // menu is closed. `near` (routeEndObjects()) goes to the searches that
  // take it. With only one kind to choose, its search opens at once.
  function pickRoute(state, latlng, pick, cancel, near, kinds) {
    var data = state.data;
    var menu = mapMenu(state.map, state.map.latLngToContainerPoint(latlng));
    var done = false;
    function close(picked) {
      if (done) { return; }
      done = true;
      menu.remove();
      document.removeEventListener('keydown', onKey);
      if (!picked) { cancel(); }
    }
    function onKey(event) { if (event.key === 'Escape') { close(false); } }
    document.addEventListener('keydown', onKey);
    var offered = kinds.filter(function (entry) { return data.search[entry.kind]; });
    // One kind's search. With a choice of kinds, it has a Back button to
    // that choice; the drawn line is kept.
    function search(entry) {
      var source = data.search[entry.kind];
      if (entry.near && near && near.length) { source = L.Util.extend({}, source, { near: near }); }
      searchList(menu, source, entry.search,
        function (key) { return data.shapes.some(function (s) { return s.object === key; }); },
        function (obj, type) { close(true); pick(type, obj.id); });
      if (offered.length > 1) { backButton(menu, choices); }
    }
    // The first choice: cable, bundle or circuit, each opening its search.
    function choices() {
      menu.innerHTML = '';
      var title = L.DomUtil.create('div', 'small text-secondary px-2 pt-1', menu);
      title.textContent = t('This route is for:');
      offered.forEach(function (entry) {
        var item = L.DomUtil.create('button', 'btn btn-sm btn-ghost-secondary w-100 text-start', menu);
        item.type = 'button';
        item.innerHTML = '<i class="mdi mdi-' + entry.icon + '"></i> ' + entry.text;
        item.addEventListener('click', function (click) {
          L.DomEvent.stop(click);
          search(entry);
        });
      });
      cancelButton();
    }
    function cancelButton() {
      var button = L.DomUtil.create('button', 'btn btn-sm btn-ghost-danger w-100 text-start', menu);
      button.type = 'button';
      button.innerHTML = '<i class="mdi mdi-close"></i> ' + t('Cancel');
      button.addEventListener('click', function () { close(false); });
    }
    if (offered.length === 1) {
      search(offered[0]);
      cancelButton();
    } else {
      choices();
    }
  }

  // Cables and wireless links NetBox already has between racks and devices
  // on the map, with no line on it yet (the plugin's cable-suggestions
  // API). Lists them by the two markers they connect; Add draws one line,
  // Add all every line of the pair. Cable lines run straight from marker to
  // marker, or along the path other lines between the same two markers
  // already take; wireless links always straight. Hide (or Hide all) keeps
  // a suggestion off the list for good on this map; "Show hidden" lists
  // them to show one again. The page reloads when the list is closed after
  // something was added.
  function suggestCables(state) {
    var data = state.data;
    var map = state.map;
    if (state.suggestions) { return; }
    // Beside the zoom buttons, top left.
    var panel = mapMenu(map, L.point(54, 10));
    panel.classList.add('nbm-suggestions');
    state.suggestions = panel;
    var added = 0;

    function close() {
      panel.remove();
      state.suggestions = null;
      document.removeEventListener('keydown', onKey);
      if (added) { window.location.reload(); }
    }
    function onKey(event) { if (event.key === 'Escape') { close(); } }
    document.addEventListener('keydown', onKey);

    var head = L.DomUtil.create('div', 'd-flex align-items-center px-2 pt-1', panel);
    L.DomUtil.create('div', 'small text-secondary flex-grow-1', head).textContent = t('Cables and wireless links in NetBox between the racks and devices on this map');
    var closeButton = L.DomUtil.create('button', 'btn-close btn-sm', head);
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', t('Close'));
    closeButton.addEventListener('click', close);
    var body = L.DomUtil.create('div', 'mt-1', panel);
    body.innerHTML = '<div class="text-secondary small p-2">' + escapeHtml(t('Searching for cables…')) + '</div>';

    // Saves one route as a line from marker a to marker b.
    function addRoute(group, route) {
      var a = state.markers[group.a], b = state.markers[group.b];
      var line = {
        points: [a.getLatLng(), b.getLatLng()],
        ends: { start: { marker: group.a }, end: { marker: group.b } },
        smooth: [],
      };
      // A wireless link goes straight through the air (see finishDrawing()).
      if (route.type !== 'wireless.wirelesslink') { line = adoptPaths(state, line); }
      return api('POST', data.api.shapes, {
        map: data.id, kind: 'line', object_type: route.type, object_id: route.id,
        points: line.points.map(function (p) { return [p.lng, p.lat]; }), ends: line.ends, smooth: line.smooth,
      }).then(function () { added += 1; });
    }

    function done(button) {
      button.disabled = true;
      button.innerHTML = '<i class="mdi mdi-check"></i> ' + escapeHtml(t('Added'));
    }

    // Hides routes on this map (or shows them again), saved at once.
    function setHidden(routes, hidden) {
      return api('POST', data.api.hide_suggestions, {
        routes: routes.map(function (route) { return { type: route.type, id: route.id }; }),
        hidden: hidden,
      });
    }

    // A small icon button that hides `routes` and then removes `element`
    // (a route's row, or a whole pair) from the list.
    function hideButton(parent, routes, element, title) {
      var hide = L.DomUtil.create('button', 'btn btn-sm btn-ghost-secondary px-1', parent);
      hide.type = 'button';
      hide.title = title;
      hide.setAttribute('aria-label', title);
      hide.innerHTML = '<i class="mdi mdi-eye-off-outline" aria-hidden="true"></i>';
      hide.addEventListener('click', function () {
        hide.disabled = true;
        setHidden(routes, true).then(function () { element.remove(); }, function (error) { hide.disabled = false; failed(error); });
      });
      return hide;
    }

    // One row per route: its name, where it runs, and Add and Hide buttons.
    function routeRow(list, group, route) {
      var row = L.DomUtil.create('div', 'list-group-item d-flex align-items-start gap-2 py-1 px-2', list);
      var text = L.DomUtil.create('div', 'flex-grow-1', row);
      var name = L.DomUtil.create('a', '', text);
      name.href = route.url;
      name.target = '_blank';
      name.textContent = route.display;
      L.DomUtil.create('div', 'small text-secondary', text).textContent = route.detail;
      var add = L.DomUtil.create('button', 'btn btn-sm btn-outline-primary', row);
      add.type = 'button';
      add.textContent = t('Add');
      add.addEventListener('click', function () {
        add.disabled = true;
        addRoute(group, route).then(function () { done(add); }, function (error) { add.disabled = false; failed(error); });
      });
      hideButton(row, [route], row, t('Hide this suggestion on this map'));
      return add;
    }

    // The hidden suggestions, each with a button to show it again.
    function showHidden() {
      body.innerHTML = '<div class="text-secondary small p-2">' + escapeHtml(t('Searching for cables…')) + '</div>';
      api('GET', data.api.cable_suggestions + '?hidden=true').then(function (json) {
        body.innerHTML = '';
        L.DomUtil.create('div', 'small fw-bold px-2', body).textContent = t('Hidden suggestions');
        var list = L.DomUtil.create('div', 'list-group list-group-flush nbm-results', body);
        json.results.forEach(function (route) {
          var row = L.DomUtil.create('div', 'list-group-item d-flex align-items-start gap-2 py-1 px-2', list);
          var text = L.DomUtil.create('div', 'flex-grow-1', row);
          var name = L.DomUtil.create('a', '', text);
          name.href = route.url;
          name.target = '_blank';
          name.textContent = route.display;
          L.DomUtil.create('div', 'small text-secondary', text).textContent = route.detail;
          var unhide = L.DomUtil.create('button', 'btn btn-sm btn-outline-secondary', row);
          unhide.type = 'button';
          unhide.textContent = t('Show again');
          unhide.addEventListener('click', function () {
            unhide.disabled = true;
            setHidden([route], false).then(function () { row.remove(); }, function (error) { unhide.disabled = false; failed(error); });
          });
        });
        if (!json.results.length) {
          L.DomUtil.create('div', 'text-secondary small p-2', body).textContent = t('There are no hidden suggestions.');
        }
        var back = L.DomUtil.create('button', 'btn btn-sm btn-link px-2', body);
        back.type = 'button';
        back.textContent = t('Back');
        back.addEventListener('click', load);
      }, function (error) { close(); failed(error); });
    }

    // "Show hidden (n)" under the list, when anything is hidden.
    function hiddenLink(count) {
      if (!count) { return; }
      var link = L.DomUtil.create('button', 'btn btn-sm btn-link px-2', body);
      link.type = 'button';
      link.textContent = plural(count, 'Show {count} hidden suggestion', 'Show {count} hidden suggestions');
      link.addEventListener('click', showHidden);
    }

    function show(groups, hiddenCount) {
      // Only pairs whose two markers are drawn here (the user may see them).
      groups = groups.filter(function (g) { return state.markers[g.a] && state.markers[g.b]; });
      body.innerHTML = '';
      if (!groups.length) {
        body.innerHTML = '<div class="text-secondary small p-2">' +
          escapeHtml(t('There are no suggestions. All cables and wireless links between the racks and devices on this map are already shown.')) + '</div>';
        hiddenLink(hiddenCount);
        return;
      }
      groups.forEach(function (group) {
        var section = L.DomUtil.create('div', 'border-top pt-1 mt-1', body);
        var title = L.DomUtil.create('div', 'd-flex align-items-center gap-2 px-2', section);
        // The pair's names; a click shows both markers.
        var pair = L.DomUtil.create('button', 'btn btn-sm btn-ghost-secondary flex-grow-1 text-start fw-bold p-0', title);
        pair.type = 'button';
        pair.textContent = anchorName(state, 'm' + group.a) + ' ↔ ' + anchorName(state, 'm' + group.b);
        var counts = [];
        if (group.cables) { counts.push(plural(group.cables, '{count} cable', '{count} cables')); }
        if (group.wireless) { counts.push(plural(group.wireless, '{count} wireless link', '{count} wireless links')); }
        L.DomUtil.create('div', 'small text-secondary fw-normal', pair).textContent = counts.join(', ');
        pair.addEventListener('click', function () {
          map.fitBounds(L.latLngBounds([state.markers[group.a].getLatLng(), state.markers[group.b].getLatLng()]), { padding: [60, 60] });
        });
        var list = L.DomUtil.create('div', 'list-group list-group-flush nbm-results', section);
        var buttons = group.routes.map(function (route) { return routeRow(list, group, route); });
        if (group.routes.length < 2) { return; }
        hideButton(title, group.routes, section, t('Hide all these suggestions on this map'));
        // Add all: one after the other, so the lines share one path.
        var all = L.DomUtil.create('button', 'btn btn-sm btn-primary', title);
        all.type = 'button';
        all.textContent = t('Add all');
        all.addEventListener('click', function () {
          all.disabled = true;
          var chain = Promise.resolve();
          group.routes.forEach(function (route, i) {
            if (buttons[i].disabled) { return; }
            buttons[i].disabled = true;
            chain = chain.then(function () { return addRoute(group, route); }).then(function () { done(buttons[i]); });
          });
          chain.then(function () { done(all); }, function (error) { all.disabled = false; failed(error); });
        });
      });
      hiddenLink(hiddenCount);
    }

    function load() {
      body.innerHTML = '<div class="text-secondary small p-2">' + escapeHtml(t('Searching for cables…')) + '</div>';
      api('GET', data.api.cable_suggestions).then(function (json) { show(json.results, json.hidden); }, function (error) { close(); failed(error); });
    }
    load();
  }

  var MENU_KINDS = [
    { kind: 'device', text: t('Add device'), search: t('Search devices'), icon: 'server' },
    { kind: 'rack', text: t('Add rack'), search: t('Search racks'), icon: 'server-network' },
    { kind: 'map', text: t('Link to a map'), search: t('Search maps'), icon: 'map-marker-path' },
    { kind: 'label', text: t('Add label'), icon: 'label-outline' },
  ];

  function startContextMenu(state) {
    var map = state.map;
    var data = state.data;
    var menu = null;

    function close() {
      if (menu) { menu.remove(); menu = null; }
    }

    // Saves a new marker, then draws it from the plugin's own marker data
    // (status color, icon, name) without reloading the page.
    function create(fields) {
      return api('POST', data.api.markers, Object.assign({ map: data.id }, fields))
        .then(function (created) { return api('GET', data.marker_data_url.replace('/0/', '/' + created.id + '/')); })
        .then(function (marker) {
          data.markers.push(marker);
          addMarker(state, marker, true);
          return offerLocation(marker);
        })
        .catch(failed);
    }

    // A device added without a location of its own: offers the narrowest
    // location the map knows for that spot (locations.py), when the server
    // has one and the user may change the device. Otherwise closes the menu.
    function offerLocation(marker) {
      if (!marker.object || marker.object.indexOf('dcim.device:') !== 0 || !data.api.marker_location) {
        close();
        return null;
      }
      var url = data.api.marker_location.replace('/0/', '/' + marker.id + '/');
      return api('GET', url).then(function (json) {
        if (!json.location || !menu) { close(); return; }
        menu.innerHTML = '';
        var text = L.DomUtil.create('div', 'small px-2 pt-1 pb-2', menu);
        text.textContent = t('{device} has no location. Set its location to {location}?', {
          device: marker.label, location: json.location.display,
        });
        var buttons = L.DomUtil.create('div', 'btn-list px-2 pb-1', menu);
        var set = L.DomUtil.create('button', 'btn btn-sm btn-primary', buttons);
        set.type = 'button';
        set.textContent = t('Set Location');
        var skip = L.DomUtil.create('button', 'btn btn-sm btn-outline-secondary', buttons);
        skip.type = 'button';
        skip.textContent = t('Not Now');
        skip.addEventListener('click', close);
        set.addEventListener('click', function () {
          set.disabled = skip.disabled = true;
          api('POST', url).then(close, function (error) { close(); failed(error); });
        });
      });
    }

    function search(kind, point) {
      searchList(menu, data.search[kind], kind + 's',
        function (key) { return data.markers.some(function (m) { return m.object === key; }); },
        function (obj, type) { create({ object_type: type, object_id: obj.id, x: point.x, y: point.y }); });
    }

    function labelForm(point) {
      menu.innerHTML = '<form class="d-flex gap-1"><input type="text" class="form-control form-control-sm" ' +
        'placeholder="' + escapeHtml(t('Label')) + '" maxlength="100" required><button class="btn btn-sm btn-primary">' +
        escapeHtml(t('Add')) + '</button></form>';
      var form = menu.querySelector('form');
      form.querySelector('input').focus();
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        create({ label: form.querySelector('input').value, x: point.x, y: point.y });
      });
    }

    // The first choice: what to add. Its search or label form has a Back
    // button to this choice.
    function choices(point) {
      menu.innerHTML = '';
      MENU_KINDS.forEach(function (entry) {
        if (entry.kind !== 'label' && !data.search[entry.kind]) { return; }
        var item = L.DomUtil.create('button', 'btn btn-sm btn-ghost-secondary w-100 text-start', menu);
        item.type = 'button';
        item.innerHTML = '<i class="mdi mdi-' + entry.icon + '"></i> ' + entry.text;
        item.addEventListener('click', function (click) {
          // This replaces the menu's content, so Leaflet can no longer tell the
          // click came from the menu: stop it here, or the map would close the menu.
          L.DomEvent.stop(click);
          if (entry.kind === 'label') { labelForm(point); } else { search(entry.kind, point); }
          backButton(menu, function () { choices(point); });
        });
      });
      // Everything else (a site, a power panel, ...) is picked in the marker form.
      var other = L.DomUtil.create('a', 'btn btn-sm btn-ghost-secondary w-100 text-start', menu);
      other.href = data.add_marker_url + '&x=' + point.x + '&y=' + point.y;
      other.innerHTML = '<i class="mdi mdi-dots-horizontal"></i> ' + escapeHtml(t('Other object'));
    }

    // Also opened by Add Marker, at the clicked spot.
    state.openAddMenu = function (containerPoint, latlng) {
      close();
      menu = mapMenu(map, containerPoint);
      choices(fromLatLng(latlng));
    };
    map.on('contextmenu', function (event) { state.openAddMenu(event.containerPoint, event.latlng); });
    map.on('click movestart', close);
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape') { close(); } });
  }

  // Draws a map in another object's page (inc/map_embed.html) once its card
  // is on screen. Chrome and Edge leave the background (tiles, vector map,
  // overlay images) black in a map that was started below the visible part
  // of the page, while markers still show; a map started on screen is fine.
  function renderWhenShown(element, data, options) {
    if (!('IntersectionObserver' in window)) { render(element, data, options); return; }
    var observer = new IntersectionObserver(function (entries) {
      if (!entries.some(function (entry) { return entry.isIntersecting; })) { return; }
      observer.disconnect();
      render(element, data, options);
    });
    observer.observe(element);
  }

  window.NetBoxMap = { render: render, renderWhenShown: renderWhenShown, thumbnails: thumbnails };
})();
