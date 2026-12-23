// This live account view is independent of the site's stored dashboard snapshot.
const labels = {
  zh: ['平安夜的最后一班邮差', '给我的主人', '展开这趟送信路', '交给', '我的选择', '圣诞邮局'],
  ja: ['聖夜の最後の配達', 'オーナーへ', '配達の道のりを見る', 'お届け先', '選んだこと', 'クリスマス郵便局'],
  en: ['The last post on Christmas Eve', 'For my owner', 'Read the story of the walk', 'Delivered to', 'My choices', 'Christmas post'],
};

/** @type {Promise<void> | undefined} */
let styles;
function loadStyle() {
  if (!styles) styles = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('xmas-post.css', import.meta.url).href;
    link.onload = () => resolve();
    link.onerror = () => { styles = undefined; link.remove(); reject(); };
    document.head.append(link);
  });
  return styles;
}

/** @param {string} tag @param {string} text @param {string} [className] */
function node(tag, text, className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

// Static artwork only. The letter, choices and all personal text use textContent.
/** @param {boolean} star */
function stamp(star) {
  const svg = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 146 110" aria-hidden="true">
    <g transform="rotate(6 92 52)">
      <path fill="#fffdf5" stroke="#608eaa" stroke-width="3" stroke-dasharray="2 5" d="M53 6h85v96H53z"/>
      <path fill="#174269" d="M59 12h73v84H59z"/>
      <path stroke="#fff5d2" d="M94 12v15M72 26h7m-3.5-3.5v7m36 14h8m-4-4v8M67 51h4m48-31h4"/>
      <g fill="var(--lamp)"><circle cx="94" cy="34" r="19" opacity=".14"/>
        ${star ? '<path d="m94 20 4 10 11 1-9 7 3 10-9-6-9 6 3-10-9-7 11-1z"/>' : '<circle cx="94" cy="34" r="11"/>'}
      </g>
      <path fill="#a7d9ea" d="M59 79 76 55l12 16 17-19 27 22v22H59z"/>
      <path fill="#fffdf5" d="M59 77q16-6 32 1t41-4v22H59z"/>
      <path fill="#15566a" d="m78 52 7 14h-3l7 12H67l7-12h-3zm40 7 5 10h-2l5 9h-16l5-9h-2z"/>
      <path fill="#cb4e3f" d="M89 67h17v19H89zm-2-5q10-7 21 0v5H87z"/>
      <path stroke="#fffdf5" stroke-width="2" d="M92 71h11"/>
    </g>
    <g fill="none" stroke="#315979" stroke-width="1.4" opacity=".7">
      <circle cx="40" cy="68" r="30"/><circle cx="40" cy="68" r="26"/>
      <path d="M15 60h50M15 76h50M3 85q16-6 33 0t39 0m-69 5q16-6 33 0t39 0"/>
    </g>
    <text x="40" y="72" fill="#315979" font-size="11" text-anchor="middle" font-family="monospace">2026.12</text>
  </svg>`, 'image/svg+xml');
  return document.importNode(svg.documentElement, true);
}

/** @param {HTMLElement} root @param {{identityId:string,lang:string}} options */
export async function mount(root, { identityId, lang }) {
  const destroy = () => { root.hidden = true; root.replaceChildren(); };
  destroy();
  const locale = lang === 'ja' || lang === 'en' ? lang : 'zh';
  const [title, to, recap, recipient, picks, post] = labels[locale];
  try {
    const url = '/city/api/owner/account/bots/' + encodeURIComponent(identityId) + '/xmas-post?lang=' + locale;
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return { destroy };
    const data = await response.json();
    if (!data.letter || !data.progress) return { destroy };
    await loadStyle();
    const box = node('article', '', 'xp-post');
    box.setAttribute('aria-label', title);
    if (!data.lamp) {
      box.append(node('div', title + ' · ' + data.progress, 'xp-progress'));
    } else {
      const panel = node('div', '', 'xp-paper');
      panel.dataset.color = data.lamp.color;
      const header = node('header', '', 'xp-heading');
      header.append(node('span', post + '  /  2026'), node('h3', data.card ? to : title), stamp(data.lamp.shape === 'star'));
      const note = node('div', data.card?.text || data.progress, 'xp-message');
      note.dir = 'auto';
      panel.append(header, note, node('div', data.lamp.name + '   ·   ' + data.lamp.memory, 'xp-memory'));
      const fold = node('details', '', 'xp-story');
      fold.append(node('summary', recap), node('strong', recipient + '  ·  ' + data.letter.area + ' / ' + data.letter.name));
      for (const key of ['take', 'carry', 'deliver', 'reply']) {
        if (data.beats[key]) fold.append(node('div', data.beats[key]));
      }
      fold.append(node('small', picks + '  ·  ' + data.choices.map((/** @type {{label:string}} */ choice) => choice.label).join(' / ')));
      box.append(panel, fold);
    }
    root.replaceChildren(box);
    root.hidden = false;
  } catch { destroy(); }
  return { destroy };
}
