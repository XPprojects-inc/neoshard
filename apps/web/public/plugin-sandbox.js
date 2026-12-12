// NeoShard plugin sandbox loader. Runs inside an opaque-origin iframe with no
// network access. The host sends the (hash-verified) plugin code once; the
// plugin gets a tiny API object and nothing else.
(function () {
  "use strict";
  var listeners = [];
  var loaded = false;
  var pending = [];
  function failed() {
    // Error strings can contain message content. Report only the failure.
    parent.postMessage({ type: "error" }, "*");
  }
  window.addEventListener("error", failed);
  window.addEventListener("unhandledrejection", failed);
  var api = Object.freeze({
    onMessage: function (cb) {
      if (typeof cb === "function") listeners.push(cb);
    },
    sendMessage: function (channelId, content) {
      var msg = { type: "send-message", channelId: channelId == null ? "" : String(channelId), content: String(content) };
      // Preserve sends during initialization, but only after successful startup.
      if (pending === null) parent.postMessage(msg, "*");
      else if (pending.length < 5) pending.push(msg);
    },
  });
  window.addEventListener("message", function (e) {
    if (e.source !== parent || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "load" && !loaded && typeof e.data.code === "string") {
      loaded = true;
      try {
        new Function("neoshard", e.data.code)(api);
        parent.postMessage({ type: "loaded" }, "*");
        for (var j = 0; j < pending.length; j++) parent.postMessage(pending[j], "*");
        pending = null;
      } catch {
        failed();
      }
    } else if (e.data.type === "message") {
      for (var i = 0; i < listeners.length; i++) {
        try {
          listeners[i](e.data);
        } catch {
          failed();
          return;
        }
      }
    }
  });
  parent.postMessage({ type: "ready" }, "*");
})();
