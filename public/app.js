/* SL TEENS CONNECT - the pages people see.
   This file talks to the server (main.py). Nothing important is stored here:
   accounts, posts, photos, likes, comments, clubs and messages all live on the server. */
(function () {
'use strict';

/* ================= SETTINGS ================= */
const SPLASH_MS = 2000;       // opening screen time
const POLL_MS = 12000;        // how often we check for new alerts
const CHAT_POLL_MS = 4000;    // how often an open chat checks for new messages
const MAX_PHOTOS = 10;
const REASONS = ['Bullying or harassment', 'Nudity or sexual content', 'Hate or violence', 'Scam or fake account', 'Spam', 'Something else'];

/* ================= HELPERS ================= */
const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!(s >= 0)) return 'just now';
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  if (s < 604800) return Math.floor(s / 86400) + 'd';
  return new Date(iso).toLocaleDateString();
}
const ICON = {
  home:'<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  search:'<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  plus:'<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  bell:'<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  user:'<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  heart:'<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  comment:'<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.1A8.4 8.4 0 1 1 21 11.5z"/>',
  share:'<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  flag:'<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
  back:'<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>'
};
const ic = n => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[n] + '</svg>';
const PAL = ['#1EB53A','#0072C6','#ef7d00','#8e44ad','#d63384','#00a99d','#c0392b','#2d9cdb'];
const colorFor = s => { let h = 0; String(s).split('').forEach(c => { h = (h * 31 + c.charCodeAt(0)) >>> 0; }); return PAL[h % PAL.length]; };
const avatar = (name, cls) => '<span class="av ' + (cls || '') + '" style="background:' + colorFor(name) + '">' + esc(String(name || '?')[0].toUpperCase()) + '</span>';
const badgeHTML = b => b ? ' <span class="badge">' + esc(b) + '</span>' : '';
const nameLink = u => '<a class="uname" data-act="open-user" data-u="' + esc(u.username) + '">' + esc(u.username) + '</a>' + badgeHTML(u.badge);

/* ================= TALKING TO THE SERVER ================= */
let ME = null, CSRF = '';
class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
async function api(method, url, body) {
  const opt = {method, credentials: 'same-origin', headers: {'X-CSRF': CSRF}};
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(url, opt); } catch (e) { throw new ApiError('No internet connection. Please try again.', 0); }
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) {
    if (r.status === 401 && ME && !url.startsWith('/api/login')) { showAuth('Please log in again.'); }
    throw new ApiError((data && data.error) || 'Something went wrong. Please try again.', r.status);
  }
  return data;
}
async function safe(fn) {
  try { return await fn(); } catch (e) { if (e instanceof ApiError) toast(e.message); else { console.error(e); toast('Something went wrong'); } }
}

/* ================= STATE ================= */
let view = {name: 'home'};
let renderToken = 0;
const S = {
  authMode: 'login', ntab: 'alerts', q: '',
  draft: {text: '', imgs: [], link: '', showLink: false, club: ''},
  counts: {unread: 0, requests: 0, messages: 0},
  posts: {}, feedParams: {}, lastId: 0, clubs: [], chatSig: '', chatDraft: '', shareId: null, report: null
};

/* ================= TOAST / SHEETS ================= */
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800); }
function openSheet(html) { $('#sheet').innerHTML = html; $('#overlay').hidden = false; }
function closeSheet() { $('#overlay').hidden = true; $('#sheet').innerHTML = ''; }
function copyText(text) {
  return new Promise(res => {
    const fb = () => { try { const a = document.createElement('textarea'); a.value = text; a.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(a); a.select(); const ok = document.execCommand('copy'); a.remove(); res(ok); } catch (e) { res(false); } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => res(true), fb); else fb();
  });
}

/* ================= POSTS ================= */
function imgsHTML(p) {
  const n = p.images.length; if (!n) return '';
  return '<div class="imgs n' + Math.min(n, 4) + '">' + p.images.slice(0, 4).map((src, i) =>
    '<div class="im"><img loading="lazy" data-act="zoom" data-src="' + esc(src) + '" src="' + esc(src) + '" alt="Photo ' + (i + 1) + ' by ' + esc(p.user.username) + '">' +
    (i === 3 && n > 4 ? '<div class="more">+' + (n - 4) + '</div>' : '') + '</div>').join('') + '</div>';
}
function postHTML(p) {
  const link = p.link ? '<a class="link-chip" href="' + esc(p.link) + '" target="_blank" rel="noopener noreferrer nofollow">🔗 ' + esc((function () { try { return new URL(p.link).hostname; } catch (e) { return p.link; } })()) + '</a>' : '';
  return '<article class="post" id="post-' + p.id + '">' +
    '<div class="p-head">' + avatar(p.user.username) +
      '<div class="who">' + nameLink(p.user) + '<div class="meta"><span>' + ago(p.t) + '</span>' +
      (p.club ? '<span class="club-pill" data-act="open-club" data-id="' + p.club.id + '">' + esc(p.club.emoji) + ' ' + esc(p.club.name) + '</span>' : '') + '</div></div>' +
      (p.can_delete ? '<button class="act" data-act="delete" data-id="' + p.id + '" aria-label="Delete post" style="font-size:1.1rem">🗑</button>' : '') +
    '</div>' +
    (p.text ? '<div class="p-text">' + esc(p.text) + '</div>' : '') + imgsHTML(p) + link +
    '<div class="actions">' +
      '<button class="act like ' + (p.liked ? 'on' : '') + '" id="lk-' + p.id + '" data-act="like" data-id="' + p.id + '" aria-label="Like">' + ic('heart') + '<span>Like</span></button>' +
      '<button class="act" data-act="comment" data-id="' + p.id + '" aria-label="Comment">' + ic('comment') + '<span>Comment<span id="cc-' + p.id + '">' + (p.ncomments ? ' (' + p.ncomments + ')' : '') + '</span></span></button>' +
      '<button class="act" data-act="share" data-id="' + p.id + '" aria-label="Share">' + ic('share') + '<span>Share</span></button>' +
      '<button class="act" data-act="report" data-id="' + p.id + '" aria-label="Report">' + ic('flag') + '<span>Report</span></button>' +
    '</div>' +
    '<div class="likes" id="lc-' + p.id + '">' + likesText(p.likes) + '</div>' +
    '<div class="cbox" id="cb-' + p.id + '" hidden><div id="cl-' + p.id + '"></div>' +
      '<div class="cform"><input class="cinput" id="ci-' + p.id + '" data-id="' + p.id + '" maxlength="300" placeholder="Write a comment..." aria-label="Write a comment"><button class="btn-sm" data-act="send-comment" data-id="' + p.id + '">Send</button></div></div>' +
  '</article>';
}
const likesText = n => n === 0 ? 'Be the first to like this' : n === 1 ? '1 like' : n + ' likes';
function commentHTML(c) {
  return '<div class="cm"><b>' + esc(c.user.username) + '</b>' + badgeHTML(c.user.badge) + ' ' + esc(c.text) + ' <small>' + ago(c.t) + '</small>' +
    (c.can_delete ? '<button class="linkbtn" data-act="del-comment" data-id="' + c.id + '" data-post="">delete</button>' : '') +
    (!c.mine ? '<button class="linkbtn" data-act="report-comment" data-id="' + c.id + '">report</button>' : '') + '</div>';
}
function renderComments(pid, list) {
  const el = document.getElementById('cl-' + pid); if (!el) return;
  el.innerHTML = list.map(commentHTML).join('').replace(/data-post=""/g, 'data-post="' + pid + '"') || '<div class="cm muted">No comments yet. Say something!</div>';
  const cc = document.getElementById('cc-' + pid); if (cc) cc.textContent = list.length ? ' (' + list.length + ')' : '';
}
async function loadFeed(params) {
  const d = await api('GET', '/api/posts?' + new URLSearchParams(params));
  d.posts.forEach(p => { S.posts[p.id] = p; });
  return d;
}
function feedEnd(d) {
  S.lastId = d.posts.length ? d.posts[d.posts.length - 1].id : S.lastId;
  return '<div id="feedEnd" class="pager">' + (d.more ? '<button class="btn-sm gray" data-act="more">Load more</button>' : '') + '</div>';
}
function feedHTML(d, emptyMsg) {
  return (d.posts.map(postHTML).join('') || '<div class="empty">' + emptyMsg + '</div>') + feedEnd(d);
}
async function loadMore() {
  const d = await loadFeed(Object.assign({}, S.feedParams, {before: S.lastId}));
  const end = $('#feedEnd'); if (!end) return;
  const html = d.posts.map(postHTML).join('');
  S.lastId = d.posts.length ? d.posts[d.posts.length - 1].id : S.lastId;
  end.insertAdjacentHTML('beforebegin', html);
  end.innerHTML = d.more ? '<button class="btn-sm gray" data-act="more">Load more</button>' : '';
}

/* ================= COMPOSER ================= */
function composerHTML() {
  const d = S.draft, joined = S.clubs.filter(c => c.joined);
  return '<div class="composer card">' +
    '<div class="c-row">' + avatar(ME.username) + '<textarea id="cText" rows="2" maxlength="1500" placeholder="Share something with the community..." aria-label="Share something with the community">' + esc(d.text) + '</textarea></div>' +
    '<div class="c-prev" id="cPrev"></div>' +
    '<div class="c-link" id="cLinkRow" ' + (d.showLink ? '' : 'hidden') + '><input id="cLink" placeholder="Paste a link (https://...)" value="' + esc(d.link) + '"></div>' +
    '<div class="c-bar"><button class="chip-btn" data-act="pick-photo">📷 Photo</button><button class="chip-btn" data-act="toggle-link">🔗 Link</button>' +
    (joined.length ? '<select id="cClub" aria-label="Post to a club"><option value="">Everyone</option>' + joined.map(c => '<option value="' + c.id + '"' + (String(d.club) === String(c.id) ? ' selected' : '') + '>' + esc(c.emoji) + ' ' + esc(c.name) + '</option>').join('') + '</select>' : '') +
    '<button class="post-btn" data-act="post" id="postBtn">Post</button></div></div>';
}
function renderPreviews() {
  const el = $('#cPrev'); if (!el) return;
  el.innerHTML = S.draft.imgs.map((x, i) => '<div class="thumb"><img src="' + x.url + '" alt="Selected photo ' + (i + 1) + '"><button data-act="rm-img" data-i="' + i + '" aria-label="Remove photo">✕</button></div>').join('');
}
function compress(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1000 / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      c.toBlob(b => b ? res(b) : rej(new Error('x')), 'image/jpeg', 0.75);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
    img.src = url;
  });
}
async function addPhotos(files) {
  let skipped = 0, failed = 0;
  for (const f of files) {
    if (S.draft.imgs.length >= MAX_PHOTOS) { skipped++; continue; }
    if (!/^image\//.test(f.type)) { failed++; continue; }
    try { const b = await compress(f); S.draft.imgs.push({blob: b, url: URL.createObjectURL(b)}); renderPreviews(); } catch (e) { failed++; }
  }
  if (skipped) toast('You can add up to ' + MAX_PHOTOS + ' photos per post');
  else if (failed) toast('Some pictures could not be read');
}
async function doPost() {
  const d = S.draft, text = d.text.trim();
  if (!text && !d.imgs.length) { toast('Write something or add a photo first'); return; }
  const fd = new FormData();
  fd.append('text', text); fd.append('link', d.link.trim()); if (d.club) fd.append('club_id', d.club);
  d.imgs.forEach((x, i) => fd.append('images', x.blob, 'photo' + i + '.jpg'));
  const btn = $('#postBtn'); if (btn) { btn.disabled = true; btn.textContent = 'Posting...'; }
  try {
    const r = await api('POST', '/api/posts', fd);
    d.imgs.forEach(x => URL.revokeObjectURL(x.url));
    S.draft = {text: '', imgs: [], link: '', showLink: false, club: ''};
    S.posts[r.post.id] = r.post;
    toast('Posted! 🔥');
    if (view.name === 'home') { view = {name: 'home'}; await render({quiet: true}); window.scrollTo(0, 0); } else go('home');
  } catch (e) {
    toast(e.message || 'Could not post');
    if (btn) { btn.disabled = false; btn.textContent = 'Post'; }
  }
}

/* ================= SHARE / REPORT ================= */
const shareLink = id => location.origin + '/#post-' + id;
function openShare(id) {
  S.shareId = id;
  openSheet('<h3>Share this post</h3><div class="share-grid">' +
    '<button data-act="share-wa"><span class="ico" style="background:#25D366">💬</span>WhatsApp</button>' +
    '<button data-act="share-status"><span class="ico" style="background:#128C7E">⭕</span>WhatsApp Status</button>' +
    '<button data-act="share-tiktok"><span class="ico" style="background:#111">🎵</span>TikTok</button>' +
    '<button data-act="share-copy"><span class="ico" style="background:var(--green)">🔗</span>Copy Link</button></div>' +
    '<p class="muted" style="font-size:.8rem;margin:12px 0 0">Friends need a free SL TEENS CONNECT account to open it.</p>');
}
async function doShare(kind) {
  const link = shareLink(S.shareId), text = 'Check this out on SL TEENS CONNECT 🇸🇱';
  if (kind === 'wa') { window.open('https://wa.me/?text=' + encodeURIComponent(text + ' ' + link), '_blank', 'noopener'); closeSheet(); return; }
  const ok = await copyText(link);
  if (kind === 'copy') { closeSheet(); toast(ok ? 'Link copied! ✅' : 'Could not copy. Long-press the link to copy it'); return; }
  const app = kind === 'status' ? 'WhatsApp, open Status, and paste it' : 'TikTok and paste it in your post or bio';
  openSheet('<h3>' + (ok ? 'Link copied ✅' : 'Copy this link') + '</h3><p class="muted">Now open ' + app + '.</p>' +
    (ok ? '' : '<input type="text" readonly value="' + esc(link) + '" onfocus="this.select()">') +
    '<div style="margin-top:14px"><button class="btn-big" data-act="close-sheet">Done</button></div>');
}
function openReport(target) {
  S.report = target;
  openSheet('<h3>Report ' + (target.type === 'user' ? 'this person' : target.type === 'comment' ? 'this comment' : 'this post') + '</h3><p class="muted" style="margin:0 0 4px">Why are you reporting it?</p><div class="reasons">' +
    REASONS.map((r, i) => '<label><input type="radio" name="reason" value="' + esc(r) + '"' + (i === 0 ? ' checked' : '') + '>' + esc(r) + '</label>').join('') +
    '</div><div style="margin-top:14px"><button class="btn-big" style="background:var(--red)" data-act="report-submit">Send report</button></div>');
}
async function submitReport() {
  const t = S.report, r = document.querySelector('input[name=reason]:checked');
  const url = t.type === 'post' ? '/api/posts/' + t.id + '/report' : t.type === 'comment' ? '/api/comments/' + t.id + '/report' : '/api/users/' + encodeURIComponent(t.username) + '/report';
  await api('POST', url, {reason: r ? r.value : 'Something else'});
  closeSheet(); toast('Thanks. A moderator will take a look 🙏');
  if (t.type === 'post') {
    const el = document.getElementById('post-' + t.id);
    if (el) el.outerHTML = '<article class="post" id="post-' + t.id + '"><div class="reported">🚩 You reported this post. Thank you for keeping the community safe.</div></article>';
  }
}

/* ================= DIRECT MESSAGE BUTTON ================= */
function dmButton(u) {
  const m = {none: ['👋 Message', ''], pending_out: ['👋 Sent', 'ghost'], pending_in: ['Respond', 'yellow'], accepted: ['Chat', ''], declined: ['Unavailable', 'ghost']}[u.dm] || ['👋 Message', ''];
  return '<button class="btn-sm ' + m[1] + '" data-act="open-chat" data-u="' + esc(u.username) + '">' + m[0] + '</button>';
}
function personRow(u) {
  return '<div class="mrow">' + avatar(u.username) + '<div class="info"><span class="nm">' + nameLink(u) + '</span><span class="sub">' + esc(u.city || 'Sierra Leone') + '</span></div>' + dmButton(u) + '</div>';
}
function inviteURL() { return 'https://wa.me/?text=' + encodeURIComponent('Join me on SL TEENS CONNECT 🇸🇱 ' + location.origin); }
function membersCard(list) {
  return '<div class="card side"><h3>Members</h3>' + (list.map(personRow).join('') || '<p class="muted" style="margin:4px 0 8px">You are one of the first here! Invite your friends 🎉</p>') +
    '<button class="btn-sm" style="margin-top:8px" data-act="invite">+ Invite friends on WhatsApp</button></div>';
}

/* ================= VIEWS ================= */
const VIEWS = {};
const AFTER = {};

VIEWS.auth = async function () {
  const signup = S.authMode === 'signup';
  return '<div class="authwrap"><h1>SL TEENS CONNECT</h1><p class="tag">Your people. Your vibes. 🇸🇱</p><div class="card authcard">' +
    '<h3 style="font-size:1.2rem;margin-bottom:0">' + (signup ? 'Create your account' : 'Log in') + '</h3>' +
    '<label for="aUser">Username</label><input type="text" id="aUser" maxlength="20" autocomplete="username" autocapitalize="none" placeholder="e.g. freetown_flow">' +
    (signup ? '<p class="muted" style="font-size:.78rem;margin:4px 0 0">Use a nickname, not your full name. Letters, numbers and _ only.</p>' : '') +
    '<label for="aPass">Password</label><input type="password" id="aPass" maxlength="100" autocomplete="' + (signup ? 'new-password' : 'current-password') + '" placeholder="' + (signup ? 'At least 8 characters' : 'Your password') + '">' +
    (signup ? '<label for="aCity">Your city or town (optional)</label><input type="text" id="aCity" maxlength="40" placeholder="Freetown, Bo, Kenema, Makeni...">' +
      '<div class="rules"><b>Community rules</b><ul><li>Be kind. No bullying or hate.</li><li>Never share your phone number, address or passwords.</li><li>No nudity, violence or scams.</li><li>Do not pretend to be someone else.</li></ul></div>' +
      '<label class="agree"><input type="checkbox" id="aAgree"><span>I am a teenager (13-19) and I will follow the community rules.</span></label>' : '') +
    '<div class="formerr" id="formerr" role="alert"></div>' +
    '<button class="btn-big" style="margin-top:6px" data-act="auth-submit" id="authBtn">' + (signup ? 'Join now' : 'Log in') + '</button></div>' +
    '<div class="authsw">' + (signup ? 'Already a member? <button data-act="auth-mode" data-m="login">Log in</button>' : 'New here? <button data-act="auth-mode" data-m="signup">Create an account</button>') + '</div></div>';
};

VIEWS.home = async function () {
  const [feed, mem, cl] = await Promise.all([loadFeed({}), api('GET', '/api/members'), api('GET', '/api/clubs')]);
  S.clubs = cl.clubs; S.feedParams = {};
  return '<div class="wrap layout"><section>' +
    '<div class="members-strip">' + mem.members.map(m => '<button class="story" data-act="open-user" data-u="' + esc(m.username) + '">' + avatar(m.username, 'ring') + '<span>' + esc(m.username) + '</span></button>').join('') +
      '<button class="story" data-act="invite"><span class="av ring" style="background:var(--yellow);color:var(--yellow-d)">+</span><span>Invite</span></button></div>' +
    composerHTML() +
    '<div class="chips-row">' + S.clubs.map(c => '<button class="chip blue" data-act="open-club" data-id="' + c.id + '">' + esc(c.emoji) + ' ' + esc(c.name) + '</button>').join('') + '</div>' +
    '<div id="feed">' + feedHTML(feed, 'No posts yet. Be the first to post! 🚀') + '</div></section>' +
    '<aside class="col-side">' + membersCard(mem.members) + '</aside></div>';
};
AFTER.home = renderPreviews;

function clubRow(c) {
  return '<div class="crow"><div class="ce">' + esc(c.emoji) + '</div><div class="info" data-act="open-club" data-id="' + c.id + '"><b>' + esc(c.name) + '</b><span>' + c.members + ' member' + (c.members === 1 ? '' : 's') + ' · ' + esc(c.desc) + '</span></div>' +
    '<button class="btn-sm ' + (c.joined ? 'blue-o' : 'blue') + '" data-act="join-club" data-id="' + c.id + '">' + (c.joined ? 'Joined' : 'Join') + '</button></div>';
}
function searchResultsHTML(d, q) {
  let h = '<div class="sect">Clubs</div><div class="list">' + (d.clubs.map(clubRow).join('') || '<div class="muted" style="padding:8px 0">No clubs found.</div>') + '</div>';
  h += '<div class="sect" style="margin-top:12px">People</div><div class="list">' + (d.people.map(personRow).join('') || '<div class="muted" style="padding:8px 0">No people found.</div>') + '</div>';
  if (q) { d.posts.forEach(p => { S.posts[p.id] = p; }); h += '<div class="sect" style="margin-top:12px">Posts</div>' + (d.posts.map(postHTML).join('') || '<div class="empty">No posts match your search.</div>'); }
  return h;
}
VIEWS.search = async function () {
  const d = await api('GET', '/api/search?q=' + encodeURIComponent(S.q));
  return '<div class="narrow"><div class="searchbox"><input id="q" type="search" placeholder="Search people, clubs and posts" value="' + esc(S.q) + '" aria-label="Search"></div>' +
    '<div style="padding:0 14px 8px"><button class="btn-sm blue" data-act="new-club">+ Create a club</button></div><div id="results">' + searchResultsHTML(d, S.q) + '</div></div>';
};
let searchTimer;
function runSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => safe(async () => {
    const q = S.q, d = await api('GET', '/api/search?q=' + encodeURIComponent(q));
    if (q !== S.q || view.name !== 'search') return;
    const el = $('#results'); if (el) el.innerHTML = searchResultsHTML(d, q);
  }), 300);
}

VIEWS.club = async function () {
  const [c, feed] = await Promise.all([api('GET', '/api/clubs/' + view.id), loadFeed({club: view.id})]);
  S.feedParams = {club: view.id};
  const cl = c.club;
  return '<div class="narrow"><button class="back" data-act="back">' + ic('back') + ' Back</button>' +
    '<div class="club-head"><div class="big">' + esc(cl.emoji) + '</div><h2>' + esc(cl.name) + '</h2><p>' + esc(cl.desc) + '</p>' +
    '<div style="margin-bottom:10px;font-weight:700">' + cl.members + ' member' + (cl.members === 1 ? '' : 's') + '</div>' +
    '<button class="btn-sm ' + (cl.joined ? 'on' : '') + '" data-act="join-club" data-id="' + cl.id + '">' + (cl.joined ? '✓ Joined (tap to leave)' : 'Join club') + '</button>' +
    (cl.joined ? ' <button class="btn-sm" style="background:var(--yellow);color:var(--yellow-d)" data-act="post-in-club" data-id="' + cl.id + '">+ Post here</button>' : '') + '</div>' +
    '<div class="sect" style="margin-top:12px">Members</div><div class="list">' + (c.members.map(m => m.username === ME.username ? '<div class="mrow">' + avatar(m.username) + '<div class="info"><span class="nm">' + nameLink(m) + ' (you)</span></div></div>' : '<div class="mrow">' + avatar(m.username) + '<div class="info"><span class="nm">' + nameLink(m) + '</span><span class="sub">' + esc(m.city || '') + '</span></div></div>').join('') || '<div class="muted">No members yet.</div>') + '</div>' +
    '<div class="sect" style="margin-top:12px">Club posts</div><div id="feed">' + feedHTML(feed, 'No posts in this club yet. Start the conversation!') + '</div>' +
    (ME.is_admin ? '<div class="dangerzone"><button class="btn-sm gray" data-act="admin-del-club" data-id="' + cl.id + '">Admin: remove this club</button></div>' : '') + '</div>';
};

VIEWS.profile = async function () {
  const uname = view.u || ME.username;
  const [u, feed] = await Promise.all([api('GET', '/api/users/' + encodeURIComponent(uname)), loadFeed({user: uname})]);
  S.feedParams = {user: uname};
  const p = u.user, isMe = p.me;
  return '<div class="narrow">' + (isMe ? '' : '<button class="back" data-act="back">' + ic('back') + ' Back</button>') +
    '<div class="prof">' + avatar(p.username, 'xl') + '<h2>' + esc(p.username) + '</h2>' + (p.badge ? '<span class="badge">' + esc(p.badge) + '</span>' : '') +
    '<p class="muted">📍 ' + esc(p.city || 'Sierra Leone') + '</p>' + (p.bio ? '<p>' + esc(p.bio) + '</p>' : '') +
    '<div class="stats"><div><b>' + p.posts + '</b><span>Posts</span></div><div><b>' + p.likes + '</b><span>Likes</span></div><div><b>' + p.clubs.length + '</b><span>Clubs</span></div></div>' +
    '<div class="row">' + (isMe ? '<button class="btn-sm" data-act="edit-profile">Edit profile</button>' + (ME.is_admin ? '<button class="btn-sm yellow" data-act="nav" data-to="admin">Admin</button>' : '') + '<button class="btn-sm gray" data-act="logout">Log out</button>' : dmButton(p)) + '</div>' +
    (p.clubs.length ? '<div class="row" style="margin-top:14px">' + p.clubs.map(c => '<button class="chip blue" data-act="open-club" data-id="' + c.id + '">' + esc(c.emoji) + ' ' + esc(c.name) + '</button>').join('') + '</div>' : '') +
    '</div><div class="sect">Posts</div><div id="feed">' + feedHTML(feed, isMe ? 'You have not posted yet. Share something! 🔥' : 'No posts yet.') + '</div>' +
    (isMe ? '<div class="dangerzone"><button class="btn-sm gray" data-act="delete-account">Delete my account</button></div>' : '') + '</div>';
};

VIEWS.post = async function () {
  const r = await api('GET', '/api/posts/' + view.id);
  S.posts[r.post.id] = r.post;
  return '<div class="narrow"><button class="back" data-act="back">' + ic('back') + ' Back</button>' + postHTML(r.post) + '</div>';
};
AFTER.post = function () { toggleComments(view.id, true); };

const NOTE_ICON = {like: '❤️', comment: '💬', dm: '👋'};
VIEWS.notifs = async function () {
  const dm = await api('GET', '/api/dm');
  const reqs = dm.requests;
  const tabs = '<div class="tabs"><button class="' + (S.ntab === 'alerts' ? 'on' : '') + '" data-act="tab" data-t="alerts">Alerts</button>' +
    '<button class="' + (S.ntab === 'requests' ? 'on' : '') + '" data-act="tab" data-t="requests">👋 Requests' + (reqs.length ? '<span class="cnt">' + reqs.length + '</span>' : '') + '</button>' +
    '<button class="' + (S.ntab === 'chats' ? 'on' : '') + '" data-act="tab" data-t="chats">Chats' + (S.counts.messages ? '<span class="cnt">' + S.counts.messages + '</span>' : '') + '</button></div>';
  let body = '';
  if (S.ntab === 'alerts') {
    const n = await api('GET', '/api/notifications');
    body = n.items.map(x => '<div class="note ' + (x.read ? '' : 'fresh') + '" data-act="note" data-id="' + (x.post_id || '') + '" data-u="' + esc(x.from || '') + '" data-kind="' + esc(x.kind) + '"><span class="ni">' + (NOTE_ICON[x.kind] || '🔔') + '</span><div class="nt">' + esc(x.text) + '<small>' + ago(x.t) + '</small></div></div>').join('') ||
      '<div class="empty">Nothing yet. When people like or comment on your posts, you will see it here.</div>';
    if (n.items.some(x => !x.read)) api('POST', '/api/notifications/read').then(refreshCounts).catch(() => {});
  } else if (S.ntab === 'requests') {
    body = reqs.map(r => '<div class="req"><div class="top">' + avatar(r.username) + '<div><b>' + esc(r.username) + '</b> Sent you a 👋 Hi. Accept to chat?</div></div>' +
      '<div class="btns"><button class="btn-sm" data-act="accept" data-u="' + esc(r.username) + '">Accept</button><button class="btn-sm gray" data-act="decline" data-u="' + esc(r.username) + '">Decline</button></div></div>').join('') || '<div class="empty">No 👋 requests right now.</div>';
  } else {
    body = dm.chats.map(c => '<div class="note" data-act="open-chat" data-u="' + esc(c.username) + '">' + avatar(c.username) + '<div class="nt"><b>' + esc(c.username) + '</b>' + (c.unread ? '<span class="unread-dot">' + c.unread + ' new</span>' : '') + '<small>' + (c.status === 'pending_out' ? '👋 Waiting for them to accept' : esc(c.last)) + '</small></div></div>').join('') ||
      '<div class="empty">No chats yet. Send someone a 👋 to start!</div>';
  }
  return '<div class="narrow"><h2 class="page-title">Notifications</h2>' + tabs + body + '</div>';
};

VIEWS.chat = async function () {
  const u = view.u, d = await api('GET', '/api/dm/' + encodeURIComponent(u)), st = d.status;
  const last = d.messages.length ? d.messages[d.messages.length - 1].id : 0;
  S.chatSig = st + ':' + last + ':' + d.declined_by_me;
  let gate = '', input = '';
  if (st === 'none') gate = '<div class="gate"><div class="wv">👋</div><p><b>Say hi with a 👋 first.</b><br>To keep everyone safe, you can only send a 👋. ' + esc(u) + ' must accept before you can chat.</p><button class="btn-big" data-act="wave-send" data-u="' + esc(u) + '">Send 👋</button></div>';
  else if (st === 'pending_out') gate = '<div class="gate"><p>👋 sent. Waiting for <b>' + esc(u) + '</b> to accept. You can chat once they do.</p></div>';
  else if (st === 'pending_in') gate = '<div class="gate"><div class="wv">👋</div><p><b>' + esc(u) + '</b> Sent you a 👋 Hi. Accept to chat?</p><div class="btns"><button class="btn-sm" data-act="accept" data-u="' + esc(u) + '">Accept</button><button class="btn-sm gray" data-act="decline" data-u="' + esc(u) + '">Decline</button></div></div>';
  else if (st === 'declined') gate = '<div class="gate"><p>' + (d.declined_by_me ? 'You closed this chat.' : 'Messaging with <b>' + esc(u) + '</b> is not available.') + '<br>Nobody can send messages here.</p></div>';
  else input = '<div class="chat-input"><div class="in"><input id="chatInput" maxlength="500" placeholder="Message ' + esc(u) + '..." autocomplete="off" aria-label="Type a message"><button class="btn-sm" data-act="send-msg" data-u="' + esc(u) + '">Send</button></div></div>';
  const msgs = d.messages.map(x => '<div class="bubble ' + (x.mine ? 'me' : 'them') + (x.wave ? ' wave' : '') + '">' + esc(x.text) + '</div>').join('');
  return '<div class="chat-head"><button class="back" data-act="back" aria-label="Back">' + ic('back') + '</button>' + avatar(u) + '<div><b>' + nameLink(d.other) + '</b><div class="muted" style="font-size:.75rem">' + esc(d.other.city || 'Sierra Leone') + '</div></div>' +
    '<div class="menu-wrap"><button class="dots" data-act="chat-menu" data-u="' + esc(u) + '" data-st="' + st + '" aria-label="More">⋯</button></div></div>' +
    '<div id="msgs">' + msgs + '</div>' + gate + input;
};
AFTER.chat = function () {
  window.scrollTo(0, document.body.scrollHeight);
  const i = $('#chatInput'); if (i && S.chatDraft) { i.value = S.chatDraft; i.focus(); }
};

VIEWS.admin = async function () {
  const d = await api('GET', '/api/admin/overview'), s = d.stats;
  const reps = d.reports.map(r => {
    let what = '', acts = '';
    if (r.post_id) {
      what = '<span class="tag-red">POST' + (r.post_hidden ? ' · hidden' : '') + '</span> by <b>' + esc(r.post_author) + '</b>' + (r.post_images ? ' · ' + r.post_images + ' photo(s)' : '') + '<p>' + esc(r.post_body) + '</p>';
      acts = '<button class="btn-sm" style="background:var(--red)" data-act="adm-del-post" data-id="' + r.post_id + '">Delete post</button>' + (r.post_author_id ? '<button class="btn-sm gray" data-act="adm-ban" data-id="' + r.post_author_id + '">Ban author</button>' : '');
    } else if (r.comment_id) {
      what = '<span class="tag-red">COMMENT</span> by <b>' + esc(r.comment_author) + '</b><p>' + esc(r.comment_body) + '</p>';
      acts = '<button class="btn-sm" style="background:var(--red)" data-act="adm-del-comment" data-id="' + r.comment_id + '">Delete comment</button>' + (r.comment_author_id ? '<button class="btn-sm gray" data-act="adm-ban" data-id="' + r.comment_author_id + '">Ban author</button>' : '');
    } else {
      what = '<span class="tag-red">PERSON</span> <b>' + esc(r.target_user) + '</b>' + (r.target_banned ? ' (banned)' : '');
      acts = '<button class="btn-sm gray" data-act="adm-ban" data-id="' + r.user_id + '">' + (r.target_banned ? 'Unban' : 'Ban') + '</button>';
    }
    return '<div class="rep">' + what + '<div class="meta">Reported by ' + esc(r.reporter) + ' · ' + esc(r.reason) + ' · ' + ago(r.created_at) + '</div><div class="row">' + acts + '<button class="btn-sm" data-act="adm-resolve" data-id="' + r.id + '">Dismiss (it is fine)</button></div></div>';
  }).join('') || '<div class="empty">No open reports. 🎉</div>';
  const users = d.users.map(u => '<div class="mrow"><div class="info"><span class="nm">' + esc(u.username) + (u.is_admin ? ' <span class="badge">admin</span>' : '') + (u.is_banned ? ' <span class="tag-red">banned</span>' : '') + '</span><span class="sub">' + esc(u.city || '') + ' · joined ' + ago(u.created_at) + '</span></div>' +
    (u.is_admin ? '' : '<button class="btn-sm gray" data-act="adm-ban" data-id="' + u.id + '">' + (u.is_banned ? 'Unban' : 'Ban') + '</button>') + '</div>').join('');
  return '<div class="narrow"><button class="back" data-act="nav" data-to="profile">' + ic('back') + ' Back</button><h2 class="page-title">Admin panel 🛡️</h2>' +
    '<div class="admin-stats"><div><b>' + s.members + '</b><span>members</span></div><div><b>' + s.posts + '</b><span>posts</span></div><div><b>' + s.clubs + '</b><span>clubs</span></div><div><b>' + s.reports + '</b><span>reports</span></div></div>' +
    '<div style="padding:0 14px 8px"><a class="btn-sm" style="display:inline-block" href="/admin/backup">⬇ Download backup</a></div>' +
    '<div class="sect" style="margin-top:8px">Reports to review</div>' + reps + '<div class="sect" style="margin-top:14px">Members</div><div class="list">' + users + '</div></div>';
};

/* ================= ROUTER ================= */
function go(name, params) {
  view = Object.assign({name}, params || {});
  const n = ((history.state && history.state.n) || 0) + 1;
  history.pushState({v: view, n}, '', location.pathname);
  render(); window.scrollTo(0, 0);
}
function back() { if (history.state && history.state.n > 0) history.back(); else go('home'); }
window.addEventListener('popstate', e => { if (ME && e.state && e.state.v) { view = e.state.v; render(); } });
function setNav() {
  const map = {home: 'home', club: 'home', post: 'home', search: 'search', notifs: 'notifs', chat: 'notifs', profile: 'profile', admin: 'profile'};
  const mine = view.name === 'profile' && (!view.u || (ME && view.u === ME.username));
  const active = view.name === 'profile' && !mine ? '' : map[view.name];
  [['home','home','Home'],['search','search','Search'],['notifs','bell','Alerts'],['profile','user','Me']].forEach(a => {
    const b = $('#n-' + a[0]); if (!b) return;
    b.className = active === a[0] ? 'on' : '';
    b.innerHTML = ic(a[1]) + '<span>' + a[2] + '</span>' + (a[0] === 'notifs' ? '<span class="nb" hidden></span>' : '');
  });
  $('.plus').innerHTML = ic('plus');
  paintBadge();
}
function paintBadge() {
  const n = S.counts.unread + S.counts.requests + S.counts.messages, b = $('#n-notifs .nb');
  if (b) { b.textContent = n > 9 ? '9+' : n; b.hidden = !n; }
}
async function render(opts) {
  const my = ++renderToken, v = $('#view');
  document.body.classList.toggle('in-chat', view.name === 'chat');
  if (ME) { $('#userChip').innerHTML = avatar(ME.username, 'sm') + '<span>' + esc(ME.username) + '</span>'; setNav(); }
  if (!opts || !opts.quiet) v.innerHTML = '<div class="loading">Loading…</div>';
  let html;
  try { html = await VIEWS[view.name](); }
  catch (e) {
    if (my !== renderToken) return;
    v.innerHTML = '<div class="empty">' + esc(e.message || 'Something went wrong') + '<br><button class="btn-sm" style="margin-top:10px" data-act="retry">Try again</button></div>';
    return;
  }
  if (my !== renderToken) return;
  v.innerHTML = html;
  if (AFTER[view.name]) AFTER[view.name]();
}

/* ================= SIGN IN / OUT ================= */
function showAuth(msg) {
  ME = null; S.counts = {unread: 0, requests: 0, messages: 0};
  document.body.classList.add('auth');
  view = {name: 'auth'}; render();
  if (msg) setTimeout(() => { const e = $('#formerr'); if (e) e.textContent = msg; }, 50);
}
async function submitAuth() {
  const signup = S.authMode === 'signup', btn = $('#authBtn'), err = $('#formerr');
  const body = {username: $('#aUser').value.trim(), password: $('#aPass').value};
  if (signup) { body.city = $('#aCity').value; body.agree = $('#aAgree').checked; }
  err.textContent = ''; btn.disabled = true;
  try {
    const r = await api('POST', signup ? '/api/signup' : '/api/login', body);
    ME = r.user; CSRF = r.csrf; S.q = ''; S.ntab = 'alerts';
    startApp(true);
  } catch (e) { err.textContent = e.message; btn.disabled = false; }
}
async function startApp(fresh) {
  document.body.classList.remove('auth');
  const m = location.hash.match(/^#post-(\d+)$/);
  view = m ? {name: 'post', id: +m[1]} : {name: 'home'};
  history.replaceState({v: view, n: 0}, '', location.pathname);
  await refreshCounts();
  render();
  if (fresh && !m) toast('Welcome, ' + ME.username + '! 👋');
}
async function refreshCounts() {
  if (!ME) return;
  try {
    const old = S.counts, c = await api('GET', '/api/counts');
    S.counts = c; paintBadge();
    // if something new arrived while the Alerts screen is open, refresh it
    if (view.name === 'notifs' && (c.requests !== old.requests || c.messages !== old.messages || c.unread > old.unread)) render({quiet: true});
  } catch (e) {}
}
async function pollChat() {
  if (view.name !== 'chat') return;
  try {
    const d = await api('GET', '/api/dm/' + encodeURIComponent(view.u));
    const last = d.messages.length ? d.messages[d.messages.length - 1].id : 0;
    if (S.chatSig !== d.status + ':' + last + ':' + d.declined_by_me) { const i = $('#chatInput'); if (i) S.chatDraft = i.value; render({quiet: true}); }
  } catch (e) {}
}

/* ================= ACTIONS ================= */
async function toggleLike(id) {
  const r = await api('POST', '/api/posts/' + id + '/like');
  const b = document.getElementById('lk-' + id), c = document.getElementById('lc-' + id);
  if (b) b.classList.toggle('on', r.liked); if (c) c.textContent = likesText(r.count);
}
async function toggleComments(id, forceOpen) {
  const box = document.getElementById('cb-' + id); if (!box) return;
  const open = forceOpen ? true : box.hidden;
  box.hidden = !open;
  if (open && !box.dataset.loaded) {
    box.dataset.loaded = '1';
    document.getElementById('cl-' + id).innerHTML = '<div class="cm muted">Loading…</div>';
    try { renderComments(id, (await api('GET', '/api/posts/' + id + '/comments')).comments); } catch (e) { box.dataset.loaded = ''; toast(e.message); }
  }
  if (open && !forceOpen) { const i = document.getElementById('ci-' + id); if (i) i.focus(); }
}
async function sendComment(id) {
  const i = document.getElementById('ci-' + id); if (!i) return;
  const text = i.value.trim(); if (!text) { toast('Type your comment first'); return; }
  const r = await api('POST', '/api/posts/' + id + '/comments', {text});
  i.value = ''; renderComments(id, r.comments);
}
async function toggleClub(id) {
  const r = await api('POST', '/api/clubs/' + id + '/join');
  toast(r.joined ? 'You joined the club 💙' : 'You left the club');
  render({quiet: true});
}
function clubForm() {
  openSheet('<h3>Create a club</h3><label for="clName">Club name</label><input type="text" id="clName" maxlength="30" placeholder="e.g. Bo Football Lovers">' +
    '<label for="clEmoji">Emoji</label><input type="text" id="clEmoji" maxlength="8" value="🔥">' +
    '<label for="clDesc">What is it about?</label><textarea id="clDesc" rows="3" maxlength="200" placeholder="Tell people who should join"></textarea>' +
    '<div style="margin-top:14px"><button class="btn-big blue" data-act="save-club">Create club</button></div>');
}
async function saveClub() {
  const r = await api('POST', '/api/clubs', {name: $('#clName').value, desc: $('#clDesc').value, emoji: Array.from($('#clEmoji').value.trim())[0] || '🔥'});
  closeSheet(); toast('Your club is live! 💙'); go('club', {id: r.id});
}
async function chatAction(kind, u) {
  await api('POST', '/api/dm/' + encodeURIComponent(u) + '/' + kind);
  if (kind === 'accept') toast('Accepted! You can chat with ' + u);
  if (kind === 'decline') toast('Declined. They cannot message you.');
  if (kind === 'wave') toast('👋 sent! They need to accept before you can chat.');
  await refreshCounts();
  render({quiet: view.name === 'chat'});
}
async function sendMsg(u) {
  const i = $('#chatInput'); if (!i) return;
  const text = i.value.trim(); if (!text) return;
  i.value = ''; S.chatDraft = '';
  try { await api('POST', '/api/dm/' + encodeURIComponent(u) + '/messages', {text}); } catch (e) { i.value = text; throw e; }
  render({quiet: true});
}

/* ================= CLICKS ================= */
document.addEventListener('click', function (e) {
  if (e.target.id === 'overlay') { closeSheet(); return; }
  const el = e.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id, u = el.dataset.u;
  safe(async () => {
    switch (a) {
      case 'nav':
        if (el.dataset.to === 'profile') go('profile', {});
        else { if (el.dataset.to === 'search') S.q = ''; go(el.dataset.to); }
        break;
      case 'create': openSheet('<h3>Create</h3><button class="opt" data-act="new-post"><span class="e">📝</span>New post</button><button class="opt" data-act="new-club"><span class="e">💙</span>New club</button>'); break;
      case 'new-post': closeSheet(); if (view.name !== 'home') { go('home'); } setTimeout(() => { const t = $('#cText'); if (t) t.focus(); }, 400); break;
      case 'new-club': closeSheet(); clubForm(); break;
      case 'close-sheet': closeSheet(); break;
      case 'back': back(); break;
      case 'retry': render(); break;
      case 'like': await toggleLike(id); break;
      case 'comment': await toggleComments(id); break;
      case 'send-comment': await sendComment(id); break;
      case 'del-comment':
        await api('DELETE', '/api/comments/' + id);
        { const pid = el.dataset.post; const r = await api('GET', '/api/posts/' + pid + '/comments'); renderComments(pid, r.comments); }
        break;
      case 'report-comment': openReport({type: 'comment', id}); break;
      case 'share': openShare(id); break;
      case 'share-wa': await doShare('wa'); break;
      case 'share-status': await doShare('status'); break;
      case 'share-tiktok': await doShare('tiktok'); break;
      case 'share-copy': await doShare('copy'); break;
      case 'invite': window.open(inviteURL(), '_blank', 'noopener'); break;
      case 'report': openReport({type: 'post', id}); break;
      case 'report-submit': await submitReport(); break;
      case 'delete':
        if (confirm('Delete this post?')) { await api('DELETE', '/api/posts/' + id); const c = document.getElementById('post-' + id); if (c) c.remove(); toast('Post deleted'); if (view.name === 'post') go('home'); }
        break;
      case 'zoom': $('#lightbox img').src = el.dataset.src; $('#lightbox').hidden = false; break;
      case 'close-lightbox': $('#lightbox').hidden = true; break;
      case 'pick-photo': $('#fileInput').click(); break;
      case 'toggle-link': S.draft.showLink = !S.draft.showLink; $('#cLinkRow').hidden = !S.draft.showLink; if (S.draft.showLink) $('#cLink').focus(); break;
      case 'rm-img': { const x = S.draft.imgs.splice(+el.dataset.i, 1)[0]; if (x) URL.revokeObjectURL(x.url); renderPreviews(); break; }
      case 'post': await doPost(); break;
      case 'more': await loadMore(); break;
      case 'open-user': go('profile', {u: ME && u === ME.username ? undefined : u}); break;
      case 'open-club': go('club', {id}); break;
      case 'join-club': await toggleClub(id); break;
      case 'post-in-club': S.draft.club = id; go('home'); setTimeout(() => { const t = $('#cText'); if (t) t.focus(); }, 500); break;
      case 'save-club': await saveClub(); break;
      case 'admin-del-club': if (confirm('Remove this whole club? Its posts stay on the site.')) { await api('DELETE', '/api/admin/clubs/' + id); toast('Club removed'); go('search'); } break;
      case 'open-chat': S.chatDraft = ''; go('chat', {u}); break;
      case 'wave-send': await chatAction('wave', u); break;
      case 'accept': await chatAction('accept', u); break;
      case 'decline': await chatAction('decline', u); break;
      case 'send-msg': await sendMsg(u); break;
      case 'chat-menu':
        openSheet('<h3>' + esc(u) + '</h3><button class="opt" data-act="chat-report" data-u="' + esc(u) + '"><span class="e">🚩</span>Report this person</button>' +
          (el.dataset.st !== 'none' && el.dataset.st !== 'declined' ? '<button class="opt" data-act="chat-block" data-u="' + esc(u) + '"><span class="e">⛔</span>Block and close this chat</button>' : ''));
        break;
      case 'chat-report': closeSheet(); openReport({type: 'user', username: u}); break;
      case 'chat-block': if (confirm('Block ' + u + '? Nobody will be able to message in this chat.')) { closeSheet(); await chatAction('block', u); } break;
      case 'tab': S.ntab = el.dataset.t; render(); break;
      case 'note':
        if (id) go('post', {id: +id}); else if (el.dataset.kind === 'dm' && u) go('chat', {u});
        break;
      case 'edit-profile':
        openSheet('<h3>Edit profile</h3><label for="bioIn">Bio</label><textarea id="bioIn" rows="3" maxlength="150" placeholder="Tell people about you (no phone numbers or addresses)"></textarea><label for="cityIn">City or town</label><input type="text" id="cityIn" maxlength="40" placeholder="Freetown, Bo, Kenema..."><div style="margin-top:14px"><button class="btn-big" data-act="save-profile">Save</button></div>');
        $('#bioIn').value = ME.bio || ''; $('#cityIn').value = ME.city || '';
        break;
      case 'save-profile': {
        const bio = $('#bioIn').value, city = $('#cityIn').value;
        await api('PATCH', '/api/me/profile', {bio, city});
        const me = await api('GET', '/api/me'); ME = me.user; closeSheet(); toast('Profile saved'); render({quiet: true}); break;
      }
      case 'logout': await api('POST', '/api/logout').then(r => { CSRF = r.csrf; }); showAuth(); S.authMode = 'login'; render(); break;
      case 'delete-account':
        openSheet('<h3>Delete my account</h3><p class="muted">This permanently deletes your account, posts, photos and messages. It cannot be undone.</p><label for="delPw">Type your password to confirm</label><input type="password" id="delPw" autocomplete="current-password"><div style="margin-top:14px"><button class="btn-big" style="background:var(--red)" data-act="delete-account-go">Delete everything</button></div>');
        break;
      case 'delete-account-go': await api('POST', '/api/me/delete', {password: $('#delPw').value}); closeSheet(); const me = await api('GET', '/api/me'); CSRF = me.csrf; S.authMode = 'signup'; showAuth('Your account was deleted.'); break;
      case 'auth-mode': S.authMode = el.dataset.m; render({quiet: true}); break;
      case 'auth-submit': await submitAuth(); break;
      case 'adm-resolve': await api('POST', '/api/admin/reports/' + id + '/resolve'); render({quiet: true}); break;
      case 'adm-del-post': if (confirm('Delete this post for good?')) { await api('DELETE', '/api/posts/' + id); render({quiet: true}); } break;
      case 'adm-del-comment': await api('DELETE', '/api/comments/' + id); render({quiet: true}); break;
      case 'adm-ban': { const r = await api('POST', '/api/admin/users/' + id + '/ban'); toast(r.banned ? 'Person banned' : 'Person unbanned'); render({quiet: true}); break; }
    }
  });
});
document.addEventListener('input', function (e) {
  const t = e.target;
  if (t.id === 'cText') S.draft.text = t.value;
  else if (t.id === 'cLink') S.draft.link = t.value;
  else if (t.id === 'q') { S.q = t.value; runSearch(); }
  else if (t.id === 'chatInput') S.chatDraft = t.value;
});
document.addEventListener('change', function (e) {
  if (e.target.id === 'cClub') S.draft.club = e.target.value;
  if (e.target.id === 'fileInput') { const files = Array.from(e.target.files || []); e.target.value = ''; addPhotos(files); }
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') { $('#lightbox').hidden = true; closeSheet(); }
  if (e.key !== 'Enter' || e.shiftKey) return;
  const t = e.target;
  if (t.classList && t.classList.contains('cinput')) { e.preventDefault(); safe(() => sendComment(t.dataset.id)); }
  else if (t.id === 'chatInput') { e.preventDefault(); safe(() => sendMsg(view.u)); }
  else if (t.id === 'aUser' || t.id === 'aPass' || t.id === 'aCity') { e.preventDefault(); safe(submitAuth); }
});
$('#lightbox').addEventListener('click', function (e) { if (e.target === this) this.hidden = true; });

/* ================= START ================= */
async function boot() {
  $('#app').hidden = false;
  try {
    const r = await api('GET', '/api/me');
    CSRF = r.csrf; ME = r.user;
  } catch (e) { toast(e.message); }
  if (ME) startApp(false); else showAuth();
}
setInterval(() => { if (ME && !document.hidden) refreshCounts(); }, POLL_MS);
setInterval(() => { if (ME && !document.hidden && view.name === 'chat') pollChat(); }, CHAT_POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && ME) refreshCounts(); });
window.addEventListener('hashchange', () => { if (ME) { const m = location.hash.match(/^#post-(\d+)$/); if (m) { view = {name: 'post', id: +m[1]}; render(); } } });
const bootPromise = boot();
setTimeout(function () {                        // opening screen shows for 2 seconds
  const s = $('#splash'); s.classList.add('out');
  bootPromise.then(() => {}); setTimeout(() => s.remove(), 500);
}, SPLASH_MS);

})();
