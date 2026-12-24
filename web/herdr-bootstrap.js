const e = new URL(window.__HERDR_ENTRY__ || "/builds/1.0.59-393-9a71901cce269b60/index.html", location);
  e.search = location.search;
  e.hash = location.hash;
  location.replace(e);
