const e = new URL(window.__HERDR_ENTRY__ || "/builds/1.0.58-393-e3dcd07fab654d1c/index.html", location);
  e.search = location.search;
  e.hash = location.hash;
  location.replace(e);
