// Start-up helpers, kept out of index.html so the Content-Security-Policy can forbid inline scripts.
      (function () {
        var app = /PureVegiApp/.test(navigator.userAgent) || (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone;
        var boot = document.getElementById("boot-loader");
        if (!app || !boot) return;
        boot.classList.add("pv-splash");
        boot.innerHTML = document.getElementById("pv-splash-tpl").innerHTML;
        boot.dataset.until = String(Date.now() + 1500); // let the animation play
      })();
    
      // Safety net: if the site hasn't appeared after 12 seconds (server asleep, or a script error),
      // say so and offer a retry instead of spinning forever. Any script error is shown too.
      (function () {
        var errs = [];
        window.addEventListener("error", function (e) { errs.push(e.message || String(e)); });
        window.addEventListener("unhandledrejection", function (e) { errs.push(String((e.reason && e.reason.message) || e.reason)); });
        setTimeout(function () {
          var boot = document.getElementById("boot-loader");
          if (!boot || boot.classList.contains("gone")) return;
          var p = boot.querySelector("p") || boot.appendChild(document.createElement("p"));
          p.innerHTML = "This is taking longer than usual. <button type=\"button\" data-retry style=\"margin-left:8px;padding:8px 14px;border-radius:999px;border:0;background:#023e32;color:#fff;font:inherit;cursor:pointer\">Try again</button>"
            + (errs.length ? "<br><small style=\"font-weight:400;opacity:.7\">" + errs.slice(0, 2).join(" · ").replace(/</g, "&lt;") + "</small>" : "");
          var retry = p.querySelector("[data-retry]");
          if (retry) retry.addEventListener("click", function () { location.reload(); });
          if (document.getElementById("root").children.length) boot.classList.add("gone"); // the page did load: just uncover it
        }, 12000);
      })();
    
