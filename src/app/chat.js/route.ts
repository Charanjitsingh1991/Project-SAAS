/*
 * Embeddable live-chat loader:
 *   <script src="https://saasmodels.tech/chat.js" data-workspace="your-slug" async></script>
 * It checks the workspace has chat turned on, then shows a bubble that opens the /chat/[slug] page in an iframe.
 * Optional: data-color="#141412" for the bubble colour.
 */
const SCRIPT = `(function () {
  var s = document.currentScript;
  if (!s || window.__saasmodelsChat) return;
  var slug = s.getAttribute("data-workspace") || "";
  if (!/^[a-z0-9-]{1,80}$/i.test(slug)) return;
  window.__saasmodelsChat = true;
  var base = new URL(s.src, location.href).origin;
  var color = s.getAttribute("data-color") || "#141412";
  if (!/^#[0-9a-f]{3,8}$/i.test(color)) color = "#141412";

  fetch(base + "/api/chat/" + encodeURIComponent(slug) + "/config")
    .then(function (r) { return r.json(); })
    .then(function (c) { if (c && c.enabled) mount(); })
    .catch(function () {});

  function mount() {
    var open = false, frame = null;
    var box = document.createElement("div");
    box.style.cssText = "position:fixed;right:20px;bottom:88px;width:min(380px,calc(100vw - 24px));height:min(560px,calc(100vh - 110px));z-index:2147483000;display:none;border-radius:16px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.25);background:#fff";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-label", "Chat with us");
    btn.style.cssText = "position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;z-index:2147483000;color:#fff;background:" + color + ";box-shadow:0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center";
    btn.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
    function toggle(force) {
      open = typeof force === "boolean" ? force : !open;
      if (open && !frame) {
        frame = document.createElement("iframe");
        frame.src = base + "/chat/" + encodeURIComponent(slug);
        frame.title = "Chat";
        frame.style.cssText = "width:100%;height:100%;border:0";
        box.appendChild(frame);
      }
      box.style.display = open ? "block" : "none";
      btn.setAttribute("aria-expanded", String(open));
    }
    btn.addEventListener("click", function () { toggle(); });
    window.addEventListener("message", function (e) {
      if (e.origin === base && e.data && e.data.type === "saasmodels-chat-close") toggle(false);
    });
    document.body.appendChild(box);
    document.body.appendChild(btn);
  }
})();
`;

export function GET() {
  return new Response(SCRIPT, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
