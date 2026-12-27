const e = new URL(window.__HERDR_ENTRY__ || "/builds/1.0.60-393-75e5c49d8db66580/index.html", location);
  e.search = location.search;
  e.hash = location.hash;
  location.replace(e);
