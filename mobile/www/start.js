// Decide a dónde va la app al abrirse. Sin librerías: es lo primero que corre.
(function () {
  var app = window.DRIONY_APP || { start: "https://driony.com/login", hosts: ["driony.com", "*.driony.com"] };
  var status = document.getElementById("status");
  var retry = document.getElementById("retry");
  var home = document.getElementById("home");

  /** ¿Es una dirección de Driony? Lo guardado no puede llevar la app a otro sitio. */
  function allowed(url) {
    try {
      var u = new URL(url);
      if (u.protocol !== new URL(app.start).protocol) return false;
      return app.hosts.some(function (h) {
        return h.indexOf("*.") === 0 ? u.hostname.slice(-(h.length - 1)) === h.slice(1) : u.host === h || u.hostname === h;
      });
    } catch (e) {
      return false;
    }
  }

  /** La empresa donde se entró la última vez (la guarda la web al iniciar sesión). */
  function lastOrigin() {
    var cap = window.Capacitor;
    if (!cap || !cap.nativePromise) return Promise.resolve(null);
    return cap
      .nativePromise("Preferences", "get", { key: "driony.origin" })
      .then(function (r) {
        return r && r.value;
      })
      .catch(function () {
        return null;
      });
  }

  function offline() {
    status.textContent = "Sin conexión. Revisa tu internet y vuelve a intentarlo.";
    retry.hidden = false;
    // Por si la dirección guardada ya no existe (la empresa cambió de nombre): siempre se puede volver a entrar.
    home.hidden = false;
  }

  function go() {
    retry.hidden = true;
    home.hidden = true;
    status.textContent = "Abriendo Driony…";
    if (navigator.onLine === false) return offline();
    lastOrigin().then(function (origin) {
      window.location.replace(origin && allowed(origin) ? origin : app.start);
    });
  }

  retry.addEventListener("click", go);
  home.addEventListener("click", function () {
    window.location.replace(app.start);
  });
  window.addEventListener("online", go);
  // Esta misma página sirve de aviso cuando la web no cargó (offline.html redirige aquí con ?sin-conexion).
  if (/[?&]sin-conexion\b/.test(window.location.search)) offline();
  else go();
})();
