const e = new URL(window.__HERDR_ENTRY__ || "/builds/1.0.61-393-1de48439c182538f/index.html", location);
  e.search = location.search;
  e.hash = location.hash;
  location.replace(e);
