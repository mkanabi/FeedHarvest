// FeedHarvest content script. Loaded on facebook.com; it stays idle until the
// side panel sends a command ("detect", "start", "stop", "status", "ping").
(() => {
  if (window.__feedHarvest) return;
  window.__feedHarvest = true;

  // ------------------------------------------------------------------ constants
  const COMMENT_SEL =
    'div[role="article"][aria-label^="Comment by"], div[role="article"][aria-label^="Reply by"]';
  const FEED_SEL =
    '[role="feed"] > div, div[aria-posinset], div[data-pagelet^="FeedUnit"], div[data-pagelet^="TimelineFeedUnit"]';
  const POST_LINK_RE =
    /\/posts\/|\/permalink\/|permalink\.php|story_fbid=|multi_permalinks=|\/videos\/|\/reel\/|\/photo(\.php|\/)|[?&]fbid=|\/share\/[pvr]\/|\/watch\/?\?v=/;
  // Top-level paths that are Facebook sections, not Pages or profiles.
  const NOT_PAGE_RE =
    /^\/(watch|marketplace|gaming|friends|messages|notifications|settings|saved|events|reel|reels|stories|search|bookmarks|memories|pages|ads|business|help|privacy|policies|login|checkpoint|photo|photos|video|live|fundraisers|jobs|games|hashtag|me)(\/|$)/;
  // Group sub-pages that have no post feed.
  const GROUP_NO_FEED_RE = /^\/groups\/[^/]+\/(members|about|media|files|events|user|people|search|admin_activities)/;
  const BLOCK_RE =
    /temporarily blocked|can[’']t use this feature|going too fast|we limit how often|misusing this feature|your account (has been|is) (restricted|locked)/i;
  const MORE_COMMENTS_RE = /^(view|see|show|load)( \d+)?( more| previous| all| earlier)?( \d+)? comments?\b/i;
  const REPLIES_RE = [
    /^(view|see|show)( all)?( \d+)?( more)? (replies|reply)\b/i,
    /^\d+ (more )?(replies|reply)$/i,
    /replied\s*·\s*\d+ (replies|reply)$/i,
  ];
  const SEE_MORE_RE = /^(see|show) more$/i;
  const MONTH_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\d{1,2}\/\d{1,2}\/\d{2,4}/i;
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const UNIT = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5, y: 31536e6 };

  // ------------------------------------------------------------------ state
  const S = { running: false, stop: false, o: {}, startedAt: 0 };

  // ------------------------------------------------------------------ helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const clickPause = () => sleep(rand(S.o.clickMin * 1000, S.o.clickMax * 1000));
  const scrollPause = () => sleep(rand(S.o.scrollMin * 1000, S.o.scrollMax * 1000));
  const notIn = (sel) => (n) => !n.closest(sel);

  function send(msg) {
    try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { /* extension reloaded */ }
  }
  const progress = (text) => send({ type: "progress", text });

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return "h" + (h >>> 0).toString(36);
  }

  function num(s) {
    if (s == null || s === "") return "";
    const m = String(s).replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KM])?/i);
    if (!m) return "";
    let n = parseFloat(m[1]);
    const u = (m[2] || "").toUpperCase();
    if (u === "K") n *= 1e3;
    if (u === "M") n *= 1e6;
    return Math.round(n);
  }

  function cleanUrl(href) {
    try {
      const u = new URL(href);
      [...u.searchParams.keys()].forEach((k) => {
        if (k.startsWith("__") || k === "ref" || k.startsWith("notif")) u.searchParams.delete(k);
      });
      return u.toString();
    } catch { return href || ""; }
  }

  function profileUrl(href) {
    try {
      const u = new URL(href);
      if (u.pathname.startsWith("/profile.php")) return `${u.origin}/profile.php?id=${u.searchParams.get("id")}`;
      const gu = u.pathname.match(/\/groups\/[^/]+\/user\/(\d+)/);
      if (gu) return `${u.origin}/profile.php?id=${gu[1]}`;
      return u.origin + u.pathname.replace(/\/$/, "");
    } catch { return ""; }
  }

  function postIdFrom(url) {
    const m =
      url.match(/\/posts\/([\w.-]+)/) || url.match(/\/permalink\/(\d+)/) ||
      url.match(/story_fbid=([\w.-]+)/) || url.match(/multi_permalinks=(\d+)/) ||
      url.match(/\/videos\/(\d+)/) || url.match(/\/reel\/(\d+)/) || url.match(/[?&]fbid=(\d+)/) ||
      url.match(/\/watch\/?\?v=(\d+)/) || url.match(/\/share\/[pvr]\/([\w-]+)/);
    return m ? m[1] : "";
  }

  function setTime(d, tp) {
    const m = tp && tp.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
    if (!m) { d.setHours(12, 0, 0, 0); return; }
    let h = +m[1];
    if (m[3]) { const pm = /pm/i.test(m[3]); if (h === 12) h = 0; if (pm) h += 12; }
    d.setHours(h, +m[2], 0, 0);
  }

  // Turns Facebook time labels into a Date. Returns null when it can't tell.
  // Handles: "Just now", "5m", "3h", "2d", "1w", "1y", "2 days ago", "Yesterday at 3:15 PM",
  // "Monday at 9:00 AM", "March 5 at 10:00 AM", "March 5, 2023", "Monday, March 3, 2025 at 4:12 PM".
  function parseFbTime(raw) {
    if (!raw) return null;
    let s = raw.trim().replace(/\s+/g, " ").replace(/^(a|an) /i, "1 ");
    const now = new Date();
    if (/^just now$/i.test(s)) return now;

    let m = s.match(/^(\d+)\s*([a-z]+)( ago)?$/i);
    if (m) {
      const w = m[2].toLowerCase();
      if (/^mo/.test(w)) { const d = new Date(now); d.setMonth(d.getMonth() - +m[1]); return d; }
      const u = /^m/.test(w) ? "m" : w[0];
      return UNIT[u] ? new Date(now - +m[1] * UNIT[u]) : null;
    }

    s = s.replace(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s*/i, "");
    const tp = (s.match(/\bat (\d{1,2}:\d{2}\s*(am|pm)?)/i) || [])[1] || "";

    if (/^yesterday/i.test(s)) { const d = new Date(now - 864e5); setTime(d, tp); return d; }
    m = s.match(/^(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
    if (m) {
      const d = new Date(now);
      d.setDate(d.getDate() - ((d.getDay() - DAYS.indexOf(m[1].toLowerCase()) + 7) % 7 || 7));
      setTime(d, tp);
      return d;
    }

    let datePart = s.replace(/\s*at\s*\d{1,2}:\d{2}\s*(am|pm)?/i, "").trim();
    if (!MONTH_RE.test(datePart)) return null;
    const hasYear = /\b\d{4}\b/.test(datePart);
    if (!hasYear) datePart += " " + now.getFullYear();
    const t = Date.parse(datePart + (tp ? " " + tp : ""));
    if (isNaN(t)) return null;
    const d = new Date(t);
    if (!hasYear && d > now) d.setFullYear(d.getFullYear() - 1);
    if (d.getFullYear() < 2004 || d > new Date(+now + 864e5)) return null;
    return d;
  }

  function blocked() {
    if (/\/checkpoint\/|\/login/.test(location.pathname)) return true;
    return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="alert"]')]
      .some((d) => BLOCK_RE.test(d.innerText || ""));
  }

  function limitHit() {
    if (S.stop) return "stopped";
    if (blocked()) return "blocked";
    if (S.o.maxMinutes && Date.now() - S.startedAt > S.o.maxMinutes * 6e4) return "time limit reached";
    return null;
  }

  async function store(prefix, rows) {
    if (!rows.length) return;
    const obj = {};
    for (const r of rows) obj[prefix + r.key] = r;
    await chrome.storage.local.set(obj);
  }

  function finish(kind, reason, extra = {}) {
    S.running = false;
    progress(`Finished: ${reason}.`);
    send({ type: "done", kind, reason, ...extra });
  }

  // ------------------------------------------------------------------ page detection
  function pageName() {
    const h1 = document.querySelector('[role="main"] h1') || document.querySelector("h1");
    return (h1 && h1.innerText.trim().split("\n")[0]) ||
      document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*\|\s*Facebook\s*$/i, "");
  }

  // A post opened as a popup over the feed: a dialog with comments or a comment box.
  function postDialog() {
    return [...document.querySelectorAll('div[role="dialog"]')].reverse().find((d) =>
      d.querySelector(COMMENT_SEL) ||
      d.querySelector('[role="textbox"][aria-label*="comment" i], [aria-label*="Leave a comment" i]'));
  }

  function detect() {
    const path = location.pathname;
    let type = "other";
    if (POST_LINK_RE.test(path + location.search) || postDialog()) type = "post";
    else if (path === "/" || path === "/home.php" || /^\/groups\/feed\/?$/.test(path)) type = "feed";
    else if (/^\/groups\/[^/]+/.test(path) && !/^\/groups\/(discover|joins|create)\b/.test(path) &&
             !GROUP_NO_FEED_RE.test(path)) type = "group";
    else if (/^\/profile\.php/.test(path) || /^\/people\//.test(path) ||
             (/^\/[^/]+\/?$/.test(path) && !NOT_PAGE_RE.test(path)) ||
             document.querySelector('[role="feed"], [data-pagelet="ProfileTimeline"], ' + FEED_SEL)) type = "page";
    return { type, name: type === "post" ? "" : pageName(), url: cleanUrl(location.href) };
  }

  // ------------------------------------------------------------------ posts (feed) mode
  function feedPosts() {
    return [...document.querySelectorAll(FEED_SEL)].filter(
      (el) => !el.parentElement.closest(FEED_SEL) && !el.closest(COMMENT_SEL)
    );
  }

  async function clickPostSeeMore(el) {
    for (const b of el.querySelectorAll('[role="button"]')) {
      if (b.closest(COMMENT_SEL) || b.__fhClicked) continue;
      if (SEE_MORE_RE.test((b.textContent || "").trim())) {
        b.__fhClicked = true;
        b.click();
        await sleep(rand(300, 600));
      }
    }
  }

  async function readPost(el, ctx) {
    const own = notIn(COMMENT_SEL);
    const links = [...el.querySelectorAll("a[href]")].filter(own);

    // Facebook fills in the real link of a post's timestamp only on hover.
    for (const a of links.slice(0, 10)) a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await sleep(250);

    const pl = links.find((a) => POST_LINK_RE.test(a.href) && !/comment_id=/.test(a.href));
    let time = "", tooltip = "";
    if (pl) {
      pl.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      await sleep(600);
      const tip = document.querySelector('[role="tooltip"]');
      tooltip = tip ? tip.innerText.trim() : "";
      pl.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      time = (pl.getAttribute("aria-label") || pl.innerText || "").trim();
    }
    const tipDate = parseFbTime(tooltip);
    const date = tipDate || parseFbTime(time);

    // author
    const head = [...el.querySelectorAll("h2, h3, h4, strong")].filter(own).find((h) => h.innerText.trim());
    const author = head ? head.innerText.trim().split("\n")[0].replace(/\s*·\s*Follow$/i, "").replace(/['’]s? post$/i, "") : "";
    const authorLink = head && (head.querySelector("a[href]") || head.closest("a[href]"));

    // text
    const msg = el.querySelector(
      '[data-ad-rendering-role="story_message"], [data-ad-comet-preview="message"], [data-ad-preview="message"]'
    );
    let text = msg && own(msg) ? msg.innerText.trim() : "";
    if (!text) {
      text = [...el.querySelectorAll('div[dir="auto"]')]
        .filter((b) => own(b) && !b.parentElement.closest('div[dir="auto"]'))
        .map((b) => b.innerText.trim())
        .filter((t) => t && t !== author)
        .sort((a, b) => b.length - a.length)[0] || "";
    }

    // counts
    let comments = "", shares = "", reactions = "";
    for (const n of el.querySelectorAll('span, [role="button"]')) {
      const t = (n.textContent || "").trim();
      if (t.length > 25 || !own(n)) continue;
      let m;
      if (comments === "" && (m = t.match(/^([\d.,]+\s*[KM]?)\s+comments?$/i))) comments = num(m[1]);
      else if (shares === "" && (m = t.match(/^([\d.,]+\s*[KM]?)\s+shares?$/i))) shares = num(m[1]);
    }
    const ar = [...el.querySelectorAll("span")].find((s) => own(s) && /^All reactions:?$/i.test((s.textContent || "").trim()));
    if (ar) {
      const box = ar.parentElement && ar.parentElement.parentElement;
      const t = (box ? box.textContent : "").replace(/All reactions:?/i, "").trim();
      const others = t.match(/([\d.,]+\s*[KM]?)\s+others?/i);
      if (others) reactions = num(others[1]) + 1 + (t.split(" and ")[0].match(/,/g) || []).length;
      else if (num(t) !== "") reactions = num(t);
      else if (t) reactions = 1 + (t.match(/ and |,/g) || []).length;
    }

    // media / links
    const imgs = [...el.querySelectorAll("img")]
      .filter((i) => own(i) && i.naturalWidth >= 150 && /scontent|fbcdn/.test(i.src))
      .map((i) => i.src);
    const hasVideo = !!el.querySelector("video");
    let link_url = "";
    const ext = links.find((a) => /l\.facebook\.com\/l\.php/.test(a.href));
    if (ext) { try { link_url = new URL(ext.href).searchParams.get("u") || ""; } catch { /* ignore */ } }
    const sponsored =
      links.some((a) => /\/ads\/(about|preferences)/.test(a.href)) ||
      !!el.querySelector('[aria-label="Sponsored"]');

    const permalink = pl ? cleanUrl(pl.href) : "";
    if (!author && !permalink) return null;
    const post_id = postIdFrom(permalink) || hash(author + "|" + text.slice(0, 200));

    return {
      key: post_id,
      post_id,
      source_type: ctx.type,
      source_name: ctx.name,
      source_url: ctx.url,
      author,
      author_profile: authorLink ? profileUrl(authorLink.href) : "",
      text,
      time: tipDate ? tooltip : time,
      time_iso: date ? date.toISOString() : "",
      reactions,
      comments,
      shares,
      media_type: hasVideo ? "video" : imgs.length > 1 ? "album" : imgs.length ? "photo" : link_url ? "link" : "text",
      image_urls: imgs.join(" | "),
      link_url,
      sponsored,
      permalink,
      scraped_at: new Date().toISOString(),
    };
  }

  function matchPost(r, o) {
    if (o.skipSponsored && r.sponsored) return false;
    const t = (r.text + " " + r.author).toLowerCase();
    if (o.include.length && !o.include.some((k) => t.includes(k))) return false;
    if (o.exclude.some((k) => t.includes(k))) return false;
    if ((+r.reactions || 0) < o.minReactions) return false;
    if ((+r.comments || 0) < o.minComments) return false;
    return true;
  }

  async function scrapeFeed(o) {
    const ctx = detect();
    const done = new WeakSet();
    const seen = new Set();
    let saved = 0, checked = 0, older = 0, idle = 0;

    while (true) {
      let why = limitHit();
      if (why) return finish("posts", why, { count: saved });

      let fresh = 0;
      for (const el of feedPosts()) {
        if (done.has(el)) continue;
        if ((el.innerText || "").trim().length < 20) continue; // still loading
        done.add(el);
        fresh++;

        el.scrollIntoView({ block: "center" });
        await sleep(rand(300, 700));
        if (o.seeMore) await clickPostSeeMore(el);
        const row = await readPost(el, ctx);
        if (!row || seen.has(row.key)) continue;
        seen.add(row.key);
        checked++;

        if (o.since && row.time_iso) {
          if (new Date(row.time_iso) < o.since) {
            // 3 older posts in a row: past the date limit (1–2 can be pinned posts)
            if (++older >= 3) return finish("posts", "reached the date limit", { count: saved });
            continue;
          }
          older = 0;
        }
        if (!matchPost(row, o)) continue;

        await store("p:", [row]);
        saved++;
        progress(`Posts saved: ${saved} (checked ${checked})`);
        if (o.maxPosts && saved >= o.maxPosts) return finish("posts", "max posts reached", { count: saved });
        why = limitHit();
        if (why) return finish("posts", why, { count: saved });
      }

      window.scrollTo(0, document.documentElement.scrollHeight);
      await scrollPause();
      idle = fresh === 0 ? idle + 1 : 0;
      if (idle >= 6) return finish("posts", "end of feed", { count: saved });
    }
  }

  // ------------------------------------------------------------------ comments mode
  function scope() {
    return postDialog() || document;
  }

  // Saves the open post itself (single-post mode), so its comments link to a post row.
  async function saveOpenPost(postId) {
    const main = document.querySelector('[role="main"]');
    const el = postDialog() ||
      (main && [...main.querySelectorAll('div[role="article"], ' + FEED_SEL)].find((a) => !a.closest(COMMENT_SEL))) ||
      main;
    if (!el) return;
    if (S.o.seeMore) await clickPostSeeMore(el);
    const row = await readPost(el, { type: "post", name: "", url: cleanUrl(location.href) });
    if (!row) return;
    Object.assign(row, { key: postId, post_id: postId, permalink: row.permalink || cleanUrl(location.href) });
    await store("p:", [row]);
    progress("Saved the post. Loading comments…");
  }

  async function switchToAllComments() {
    const btn = [...scope().querySelectorAll('[role="button"]')]
      .find((b) => /^(most relevant|top comments|newest)$/i.test((b.textContent || "").trim()));
    if (!btn) return;
    btn.click();
    await sleep(1200);
    const item = [...document.querySelectorAll('[role="menuitem"]')]
      .find((m) => /^all comments/i.test((m.textContent || "").trim()));
    if (item) { item.click(); progress('Sorted comments by "All comments".'); await sleep(2500); }
    else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  function commentExpanders(o, clicked) {
    const out = [];
    scope().querySelectorAll('[role="button"]').forEach((el) => {
      if (clicked.has(el)) return;
      const t = (el.textContent || "").trim();
      if (!t || t.length > 60) return;
      if (
        MORE_COMMENTS_RE.test(t) ||
        (o.includeReplies && REPLIES_RE.some((r) => r.test(t))) ||
        (o.seeMore && SEE_MORE_RE.test(t) && el.closest(COMMENT_SEL))
      ) out.push(el);
    });
    return out;
  }

  const TIME_TAIL = /\s+((\d+|a|an)\s+(second|minute|hour|day|week|month|year)s?\s+ago)$/i;

  function readComments(postId, o) {
    const rows = [];
    let lastTopId = "";
    scope().querySelectorAll(COMMENT_SEL).forEach((n, idx) => {
      const label = n.getAttribute("aria-label") || "";
      const isReply = label.startsWith("Reply by");
      if (isReply && !o.includeReplies) return;
      const own = (el) => el.closest('[role="article"]') === n;

      const author = label.replace(/^(Comment|Reply) by /, "").replace(TIME_TAIL, "")
        .replace(/ to .+?['’]s? (comment|reply)$/i, "").trim();

      let text = [...n.querySelectorAll('div[dir="auto"]')]
        .filter((b) => own(b) && !b.parentElement.closest('div[dir="auto"]'))
        .map((b) => b.innerText.trim())
        .filter((t) => t && t !== author)
        .join("\n").trim();
      if (!text && [...n.querySelectorAll("img")].some((i) => own(i) && i.width > 60)) text = "[image/sticker/GIF]";

      const links = [...n.querySelectorAll('a[href*="comment_id"]')].filter(own);
      const tLink = links.find((a) => a.innerText.trim().length <= 12) || links[0];
      const href = tLink ? tLink.href : "";
      const q = (k) => (href.match(new RegExp("[?&]" + k + "=(\\d+)")) || [])[1] || "";
      const replyId = q("reply_comment_id");
      const commentId = replyId || q("comment_id");
      let parentId = replyId ? q("comment_id") : "";
      if (!isReply && commentId) lastTopId = commentId;
      if (isReply && !parentId) parentId = lastTopId;

      const prof = [...n.querySelectorAll("a[href]")].filter(own)
        .find((a) => /facebook\.com\//.test(a.href) && !/comment_id|\/photo|\/hashtag/.test(a.href));
      const reactEl = [...n.querySelectorAll('[aria-label*="reaction"]')].filter(own)[0];
      const time = tLink ? tLink.innerText.trim() : "";
      const date = parseFbTime(time) || parseFbTime((label.match(TIME_TAIL) || [])[1]);

      if (!author && !text) return;
      rows.push({
        key: postId + ":" + (commentId || hash(author + "|" + text.slice(0, 40))),
        post_id: postId,
        comment_id: commentId,
        parent_id: parentId,
        type: isReply ? "reply" : "comment",
        author,
        author_profile: prof ? profileUrl(prof.href) : "",
        text,
        time,
        time_iso: date ? date.toISOString() : "",
        reactions: reactEl ? num(reactEl.getAttribute("aria-label")) : "",
        permalink: cleanUrl(href),
        post_url: cleanUrl(location.href),
        position: idx,
        scraped_at: new Date().toISOString(),
      });
    });
    return rows;
  }

  async function scrapeComments(o, postId) {
    const single = !postId; // batch mode passes the post id and already has the post row
    postId = postId || postIdFrom(location.href) || hash(location.pathname);
    if (single) { try { await saveOpenPost(postId); } catch { /* comments still get scraped */ } }
    const clicked = new WeakSet();
    const seen = new Map(); // key -> text length (re-save when "See more" made it longer)
    let idle = 0, last = -1;

    if (o.allComments) await switchToAllComments();

    while (true) {
      const why = limitHit();
      if (why) return finish("comments", why, { postId, count: seen.size });

      const btns = commentExpanders(o, clicked);
      for (const b of btns) {
        if (limitHit()) break;
        clicked.add(b);
        try { b.scrollIntoView({ block: "center" }); b.click(); } catch { /* detached */ }
        await clickPause();
      }

      const all = scope().querySelectorAll(COMMENT_SEL);
      if (all.length) all[all.length - 1].scrollIntoView({ block: "end" });
      else window.scrollBy(0, 1200);
      await scrollPause();

      const fresh = [];
      for (const r of readComments(postId, o)) {
        const prev = seen.get(r.key);
        if (prev === undefined) {
          if (o.maxComments && seen.size >= o.maxComments) continue;
          seen.set(r.key, r.text.length);
          fresh.push(r);
        } else if (r.text.length > prev) {
          seen.set(r.key, r.text.length);
          fresh.push(r);
        }
      }
      await store("c:", fresh);
      progress(`Comments saved: ${seen.size} (clicked ${btns.length} buttons)`);

      if (o.maxComments && seen.size >= o.maxComments) return finish("comments", "max comments reached", { postId, count: seen.size });
      idle = btns.length === 0 && seen.size === last ? idle + 1 : 0;
      last = seen.size;
      if (idle >= 3) return finish("comments", "all comments loaded", { postId, count: seen.size });
    }
  }

  // ------------------------------------------------------------------ commands
  function normalize(x) {
    const n = (v, d) => (v === "" || v == null || isNaN(+v) ? d : +v);
    const kw = (s) => String(s || "").split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
    const o = {
      maxPosts: n(x.maxPosts, 0),
      maxComments: n(x.maxComments, 0),
      maxMinutes: n(x.maxMinutes, 0),
      since: x.since ? new Date(x.since + "T00:00:00") : null,
      clickMin: Math.max(0.3, n(x.clickMin, 0.8)),
      clickMax: Math.max(0.3, n(x.clickMax, 1.6)),
      scrollMin: Math.max(1, n(x.scrollMin, 2)),
      scrollMax: Math.max(1, n(x.scrollMax, 4)),
      include: kw(x.include),
      exclude: kw(x.exclude),
      minReactions: n(x.minReactions, 0),
      minComments: n(x.minComments, 0),
      skipSponsored: !!x.skipSponsored,
      includeReplies: x.includeReplies !== false,
      seeMore: x.seeMore !== false,
      allComments: x.allComments !== false,
    };
    if (o.clickMax < o.clickMin) o.clickMax = o.clickMin;
    if (o.scrollMax < o.scrollMin) o.scrollMax = o.scrollMin;
    return o;
  }

  async function start(msg) {
    S.running = true;
    S.stop = false;
    S.startedAt = Date.now();
    S.o = normalize(msg.opts || {});
    try {
      if (msg.mode === "posts") await scrapeFeed(S.o);
      else await scrapeComments(S.o, msg.postId);
    } catch (e) {
      finish(msg.mode, "error: " + e.message, { postId: msg.postId, count: 0 });
    }
  }

  // ------------------------------------------------------------------ "scrape this page?" prompt
  const PROMPT_TEXT = {
    post: () => "Scrape this post and its comments?",
    group: (n) => `Scrape posts from ${n ? `the group “${n}”` : "this group"}?`,
    page: (n) => `Scrape posts from ${n ? `“${n}”` : "this Page"}?`,
    feed: () => "Scrape posts from your News Feed?",
  };
  const PROMPT_CSS = `
    :host { all: initial; }
    .box { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: 290px;
      background: #fff; color: #1f2328; border: 1px solid #e2e5e9; border-radius: 12px;
      box-shadow: 0 8px 28px rgba(0,0,0,.18); padding: 14px;
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .head { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14px; }
    .head img { width: 20px; height: 20px; }
    .x { margin-left: auto; border: 0; background: none; font-size: 18px; line-height: 1;
      color: #646a73; cursor: pointer; padding: 0 2px; }
    p { margin: 8px 0 10px; }
    .note { color: #c62828; font-size: 12px; margin: 0 0 10px; }
    .btns { display: flex; gap: 8px; }
    button.b { flex: 1; font: inherit; font-weight: 600; padding: 7px 10px; border-radius: 7px;
      border: 1px solid #e2e5e9; background: #fff; color: #1f2328; cursor: pointer; }
    button.b:hover { background: #f0f1f3; }
    button.yes { background: #4f46e5; border-color: #4f46e5; color: #fff; }
    button.yes:hover { background: #4338ca; }
    label { display: flex; align-items: center; gap: 6px; margin-top: 10px; color: #646a73;
      font-size: 12px; cursor: pointer; }
  `;
  let promptShown = false;

  async function maybePrompt() {
    if (promptShown || S.running || sessionStorage.getItem("feedHarvestPrompted")) return;
    const info = detect();
    if (!PROMPT_TEXT[info.type]) return;
    const { promptOff } = await chrome.storage.local.get("promptOff");
    if (promptOff) { promptShown = true; return; }
    let panelOpen = false;
    try { ({ panelOpen } = await chrome.runtime.sendMessage({ type: "promptCheck" })); } catch { /* */ }
    if (panelOpen || promptShown) return;
    promptShown = true;
    sessionStorage.setItem("feedHarvestPrompted", "1"); // once per tab
    showPrompt(PROMPT_TEXT[info.type](info.name));
  }

  function showPrompt(text) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${PROMPT_CSS}</style>
      <div class="box" role="dialog" aria-label="FeedHarvest">
        <div class="head"><img alt=""><span>FeedHarvest</span><button class="x" title="Close">×</button></div>
        <p></p>
        <div class="btns"><button class="b yes">Yes, scrape it</button><button class="b no">Not now</button></div>
        <label><input type="checkbox"> Don't show this again</label>
      </div>`;
    root.querySelector("img").src = chrome.runtime.getURL("icons/icon32.png");
    root.querySelector("p").textContent = text;
    const close = () => {
      if (root.querySelector("input").checked) chrome.storage.local.set({ promptOff: true });
      host.remove();
    };
    root.querySelector(".x").onclick = close;
    root.querySelector(".no").onclick = close;
    root.querySelector(".yes").onclick = async () => {
      let ok = false;
      try { ({ ok } = await chrome.runtime.sendMessage({ type: "promptScrape" })); } catch { /* */ }
      if (ok) return close();
      // The panel could not be opened from here: point to the toolbar icon instead.
      const note = root.querySelector(".note") || document.createElement("p");
      note.className = "note";
      note.textContent = "Click the FeedHarvest icon in the toolbar to open the panel.";
      root.querySelector(".btns").before(note);
    };
    document.documentElement.appendChild(host);
  }

  // Facebook changes pages without reloading, so check again when the URL changes.
  let lastUrl = location.href;
  setTimeout(maybePrompt, 2500);
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    setTimeout(maybePrompt, 2500);
  }, 1500);

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    switch (msg.cmd) {
      case "ping": reply({ ok: true }); break;
      case "detect": reply(detect()); break;
      case "status": reply({ running: S.running }); break;
      case "stop": S.stop = true; reply({ ok: true }); break;
      case "start":
        if (S.running) { reply({ ok: false, error: "Already running in this tab." }); break; }
        start(msg);
        reply({ ok: true });
        break;
    }
  });
})();
