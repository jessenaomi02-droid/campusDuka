(function () {
  const page = document.currentScript.dataset.page;
  const API = "https://campusduka-api.onrender.com";
  const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  

  document.head.insertAdjacentHTML("beforeend", `<style>
    .offers{max-width:1200px;margin:28px auto;padding:0 20px;display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:22px}
    .offers .offer{aspect-ratio:2/1;min-height:0;border:3px solid #111;border-radius:24px;padding:16px;display:flex;flex-direction:column;justify-content:flex-end;align-items:flex-start;gap:4px;color:#fff;text-decoration:none;background-color:#4c1dff;background-position:center;background-repeat:no-repeat;background-size:contain;box-shadow:7px 7px 0 #111}
    .offers .offer:nth-child(2){background-color:#ff3d81}
    .offers .offer:nth-child(3){background-color:#059669}
    .offers .offer:nth-child(4){background-color:#ea580c}
    .offers .offer:not([style]){background-image:linear-gradient(135deg,rgba(255,255,255,.3),transparent 60%)}
    .offers .offer b{background:#111;color:#c6ff3d;padding:3px 12px;border-radius:10px;font-size:17px;text-transform:uppercase}
    .offers .offer span{background:#fff;color:#111;padding:2px 10px;border-radius:10px;font-size:13px;font-weight:700;text-shadow:none}
    .cx-show{max-width:1160px;width:92%;margin:26px auto;position:relative;aspect-ratio:3/1;min-height:200px;border:3px solid #111;border-radius:24px;box-shadow:8px 8px 0 #111;overflow:hidden;background:linear-gradient(120deg,#4c1dff,#ff3d81)}
    .cx-slide{position:absolute;inset:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:20px 28px;color:#fff;text-decoration:none;opacity:0;visibility:hidden;transition:.6s}
    .cx-slide.on{opacity:1;visibility:visible}
    .cx-slide b{display:block;font-size:clamp(17px,3vw,32px);text-transform:uppercase}
    .cx-slide i{display:inline-block;margin-top:10px;background:#c6ff3d;color:#111;font-style:normal;font-weight:800;padding:8px 18px;border-radius:20px}
    .cx-slide img{width:45%;height:100%;object-fit:contain;background:#fff;border-radius:16px}
  </style>`);

  const anchor = document.querySelector(".perks") || document.querySelector(".hero") || document.querySelector("nav");

  async function slideshow() {
    const ids = await (await fetch(`${API}/site/slides/${page}`)).json();
    if (!ids.length) return;
    const all = await (await fetch(`${API}/products`)).json();
    const items = all.filter(p => ids.includes(p.id));
    if (!items.length) return;
    const box = document.createElement("div");
    box.className = "cx-show";
    box.innerHTML = items.map((p, i) => {
      const link = p.category === "Food" ? `food.html?product=${p.id}`
        : p.category === "Events" ? `events.html?search=${encodeURIComponent(p.name)}`
        : `products.html?product=${p.id}`;
      return `<a class="cx-slide ${i ? "" : "on"}" href="${link}">
        <span><b>${esc(p.name)}</b>KES ${esc(p.price)}<br><i>Check it out</i></span>
        <img src="${esc((p.images && p.images[0]) || p.image || "")}" alt="${esc(p.name)}"></a>`;
    }).join("");
    anchor.after(box);
    let n = 0;
    setInterval(() => {
      n = (n + 1) % items.length;
      box.querySelectorAll(".cx-slide").forEach((s, i) => s.classList.toggle("on", i === n));
    }, 4500);
  }
  slideshow().catch(e => console.error(e));

  // Offer cards for the events page (food and products already have theirs)
  if (page === "events") {
    fetch(`${API}/site/events`).then(r => r.json()).then(site => {
      const offers = (site.offers || []).filter(o => o.on && o.title);
      if (!offers.length) return;
      anchor.insertAdjacentHTML("afterend", `<div class="offers">${offers.map(o => {
        const link = /^\s*javascript:/i.test(o.link || "") ? "#" : (o.link || "#");
        const bg = o.image ? `style="background-image:url('${esc(encodeURI(o.image))}')"` : "";
        return `<a class="offer" href="${esc(link)}" ${bg}><b>${esc(o.title)}</b><span>${esc(o.text)}</span></a>`;
      }).join("")}</div>`);
    }).catch(e => console.error(e));
  }
})();
/* Navbar for products, food and events */
(function () {
  if (document.currentScript.dataset.page === "home") return;

  document.head.insertAdjacentHTML("beforeend", `<style>
    html .navbar{top:8px;margin:8px 10px 0;height:auto;min-height:64px;padding:6px 18px;background:#111;border:2px solid #111;border-radius:40px;box-shadow:5px 5px 0 #7c3aed}
    html .logo-img{height:52px;background:#fff;padding:4px 10px;border-radius:16px;border:2px solid #c6ff3d}
    html .nav-links a{border-radius:30px;font-weight:600}
    html .nav-links a:hover{background:#2a2a2a;color:#c6ff3d}
    html .nav-links a.active{background:#c6ff3d;color:#111}
    html .cart-link{background:linear-gradient(90deg,#ff3d81,#ff7a18)}
    @media(max-width:768px){
      html .navbar{margin:6px 6px 0;justify-content:center}
      html .menu-icon, html .navbar .cart-link, html .nav-links{display:none}
      html .logo-img{height:46px}
      html .dock a[href="cart.html"]{position:relative}
      .dock-count{position:absolute;top:-6px;right:-10px;background:#e11d48;color:#fff;border-radius:20px;min-width:18px;font-size:10px;text-align:center}
    }
  </style>`);

  document.addEventListener("DOMContentLoaded", () => {
    const links = document.querySelector(".nav-links");
    if (links) {
      const home = links.querySelector('a[href="index2.html"]');
      if (home) home.parentElement.remove();
      links.insertAdjacentHTML("beforeend", '<li><a href="my-orders.html">My Orders</a></li>');
    }

    // Cart number on the bottom bar
    const cart = document.querySelector('.dock a[href="cart.html"]');
    if (!cart) return;
    const badge = document.createElement("b");
    badge.className = "dock-count";
    cart.appendChild(badge);
    const update = () => {
      let total = 0;
      ["cart", "eventCart"].forEach(key => {
        try { (JSON.parse(localStorage.getItem(key)) || []).forEach(i => total += i.quantity || 1); } catch (e) {}
      });
      badge.textContent = total;
      badge.hidden = !total;
    };
    update();
    setInterval(update, 1000);
  });
})();
