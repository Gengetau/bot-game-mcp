/** 与官网 city.css 的基础色和 journey.css 的日间主题保持一致，供城市页面按需复用。 */
export const SITE_STYLE = `
@font-face {
  font-family: City;
  src: url('/assets/city.woff2') format('woff2');
  font-weight: 100 900;
  font-display: swap;
}
@font-face {
  font-family: Barlow;
  src: url('/assets/barlow.woff2') format('woff2');
  font-display: swap;
}

:root {
  color-scheme: light;
  --ink: #10294c;
  --blue: #1165d9;
  --sub: #546b87;
  --sky: #d9eefa;
  --gold: #ffda50;
  --pad: 4.4vw;
  --wide: min(84vw, 1240px);
  font: 100%/1.6 Arial, City, "Microsoft Yahei", sans-serif;
}

.daylight {
  --ink: #123650;
  --blue: #086ca0;
  --sub: #506c80;
  --sky: #e0f4f9;
  --gold: #ffda74;
  --ocean: #0a4465;
  --line: #d8e6ea;
  --paper: #f0f8fa;
  --shadow: 0 10px 36px #154b6212, 0 2px 6px #163f5005;
}

*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
body, h1, h2, h3, p { margin: 0; }
body {
  min-height: 100svh;
  color: var(--ink);
  background: radial-gradient(ellipse 78% 520px at 95% 0%, var(--sky), transparent),
    linear-gradient(162deg, #f6fbfc, #fdfcf8 70%, #f6fafb);
  overflow-wrap: anywhere;
}
button, input, select, textarea {
  min-width: 0;
  font: inherit;
  color: inherit;
}
a, button, summary {
  color: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
button { padding: 0; border: 0; background: none; }
button:disabled { cursor: not-allowed; }
:focus-visible {
  outline: 3px solid #ffbc05;
  outline-offset: 3px;
  box-shadow: 0 0 0 3px var(--ocean, var(--ink));
}
::selection { color: #143e6c; background: #ffdc79; }

.site-header, .brand, .header-actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.site-header {
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 0.5rem var(--pad);
  min-height: 68px;
  background: #0d344a;
  color: white;
  box-shadow: 0 5px 22px #07263d13;
}
.brand {
  gap: 7px;
  text-decoration: none;
  color: white;
}
.brand svg { width: clamp(40px, 3.9vw, 76px); }
.brand span {
  font: 900 clamp(1.3rem, 1.84vw, 2.25rem)/1 City, "Microsoft Yahei", sans-serif;
  transform: skew(-9deg);
  letter-spacing: 0.055em;
}
.brand small {
  display: block;
  margin-top: 0.56em;
  font: 700 0.331em/1 Arial, sans-serif;
  letter-spacing: 0.213em;
}
.header-actions {
  margin-left: auto;
  flex-wrap: wrap;
  gap: 0.5rem clamp(0.75rem, 1.8vw, 2rem);
  font-size: 0.9375rem;
  font-weight: 600;
  letter-spacing: 0.045em;
}
.header-actions a {
  padding-block: 0.6rem;
  text-decoration: none;
}
.header-actions a:hover, .brand:hover { color: var(--gold); }

@media (max-width: 40rem) {
  .site-header { min-height: 56px; gap: 0.25rem; }
  .header-actions { font-size: 0.875rem; }
}
`;
