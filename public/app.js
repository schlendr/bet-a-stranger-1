{
const $ = id => document.getElementById(id);
const SG = window.SharedGames;
const log = $('log');
const USDC_ABI = ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)'];
const ESC_ABI = ['function deposit(bytes32 id, address a, address b, uint128 stake, bytes ticketSig)'];
const CHAINS = {
  84532: { chainId: '0x14a34', chainName: 'Base Sepolia', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://sepolia.base.org'], blockExplorerUrls: ['https://sepolia.basescan.org'] },
  8453: { chainId: '0x2105', chainName: 'Base', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] },
};

let demoToken = null, cfg, ws, provider, signerP, me = null, paired = false, busy = false, ticket = null, balTimer;

const scroll = () => log.scrollTop = log.scrollHeight;
const add = (cls, txt) => { const d = document.createElement('div'); d.className = cls; d.textContent = txt; log.appendChild(d); scroll(); return d; };
const card = html => { const d = document.createElement('div'); d.className = 'card'; d.innerHTML = html; log.appendChild(d); scroll(); return d; };
const txLink = h => cfg.explorer ? `<a href="${cfg.explorer}/tx/${h}" target="_blank" rel="noopener">view transaction</a>` : `tx ${h.slice(0, 10)}…`;
const send = m => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const ui = () => {
  $('inp').disabled = $('send').disabled = !paired;
  $('next').disabled = !me || busy;
  $('next').textContent = paired ? 'next' : 'find a stranger';
  $('bet').disabled = !paired || busy;
  $('conn').textContent = me === 'demo' ? 'playing' : me ? me.slice(0, 6) + '…' + me.slice(-4) : cfg && cfg.demo ? 'play' : 'connect wallet';
};

async function boot() {
  cfg = await (await fetch('/config.json')).json();
  $('stake').innerHTML = cfg.stakes.map(s => `<option value="${s}">${s} USDC</option>`).join('');
  if (cfg.demo) {
    $('conn').textContent = 'play';
    $('info').innerHTML = '<h2>play money mode</h2><p style="margin:0">everyone starts with 100 fake USDC. bets, payouts and the 2% fee work exactly like the real version, just without a blockchain. the strangers are real people.</p><div class="row" style="justify-content:flex-start"><button class="sm" id="refill">refill to 100 when broke</button></div>';
    $('refill').addEventListener('click', () => send({ type: 'refill' }));
    $('conn').style.display = 'none';
    ui();
    $('conn').click(); // play money: no wallet, start right away
    return;
  }
  $('esc').textContent = cfg.escrow;
  const net = CHAINS[cfg.chainId];
  $('net').innerHTML = net ? `network: ${net.chainName}${cfg.explorer ? ` · <a href="${cfg.explorer}/address/${cfg.escrow}" target="_blank" rel="noopener">see the contract</a>` : ''}${cfg.chainId === 84532 ? ' · test usdc: <a href="https://faucet.circle.com" target="_blank" rel="noopener">faucet.circle.com</a>' : ''}` : `network id ${cfg.chainId} (local test chain)`;
  add('sys', 'connect your wallet, then hit “find a stranger”. no names, no profiles.');
  ui();
}

/* ---------- wallet + login ---------- */
$('conn').addEventListener('click', async () => {
  if (me) return;
  if (cfg.demo) {
    let tok = null;
    try { tok = localStorage.getItem('bas-demo'); } catch {}
    if (!tok) { tok = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); try { localStorage.setItem('bas-demo', tok); } catch {} }
    demoToken = tok; return connectWs(null);
  }
  if (!window.ethereum) return add('sys', 'no wallet found. install a browser wallet like MetaMask or Rabby.');
  try {
    provider = new ethers.BrowserProvider(window.ethereum);
    await provider.send('eth_requestAccounts', []);
    const net = await provider.getNetwork();
    if (Number(net.chainId) !== cfg.chainId) {
      try { await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + cfg.chainId.toString(16) }] }); }
      catch (e) { if (e.code === 4902 && CHAINS[cfg.chainId]) await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [CHAINS[cfg.chainId]] }); else throw e; }
      provider = new ethers.BrowserProvider(window.ethereum);
    }
    signerP = await provider.getSigner();
    const addr = await signerP.getAddress();
    connectWs(addr);
  } catch (e) { add('sys', 'wallet: ' + (e.shortMessage || e.message)); }
});

function connectWs(addr) {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onmessage = e => onMsg(JSON.parse(e.data), addr);
  ws.onclose = () => { paired = false; me = null; ui(); add('sys', 'connection lost. reload the page.'); };
}

async function refreshBal() {
  if (!me) return;
  try {
    const u = new ethers.Contract(cfg.usdc, USDC_ABI, provider);
    $('bal').textContent = Number(ethers.formatUnits(await u.balanceOf(me), 6)).toFixed(2);
  } catch {}
}

/* ---------- messages from server ---------- */
async function onMsg(m, addr) {
  switch (m.type) {
    case 'nonce':
      if (cfg.demo) { send({ type: 'auth_demo', token: demoToken }); break; }
      try {
        const sig = await signerP.signMessage(`bet a stranger login\nnonce: ${m.nonce}`);
        send({ type: 'auth', address: addr, sig });
      } catch (e) { add('sys', 'login cancelled'); }
      break;
    case 'authed':
      if (m.demo) { me = 'demo'; $('bal').textContent = m.balance.toFixed(2); ui(); add('sys', 'you have ' + m.balance.toFixed(2) + ' fake USDC. hit “find a stranger” to chat with a random person and bet.'); break; }
      me = m.address; ui(); refreshBal(); clearInterval(balTimer); balTimer = setInterval(refreshBal, 10000);
      add('sys', 'wallet connected. find a stranger.');
      break;
    case 'waiting': log.innerHTML = ''; add('sys', 'looking for a stranger…'); break;
    case 'paired': log.innerHTML = ''; paired = true; busy = false; ui(); add('sys', 'you are now chatting with a stranger. say hi or challenge them.'); break;
    case 'left': paired = false; busy = false; ui(); add('sys', m.reason === 'next' ? 'the stranger skipped you.' : 'the stranger left.'); break;
    case 'chat': add('m th', m.text); break;
    case 'error': add('sys', m.text); break;
    case 'proposal': {
      busy = true; ui();
      const c = card(`<div class="t">the stranger bets <b>${m.stake} USDC</b> on</div><div class="big">${SG.GAMES[m.game].name}</div><div class="row"><button class="p" data-a="1">accept</button><button data-a="0">decline</button></div>`);
      c.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        c.querySelectorAll('button').forEach(x => x.disabled = true);
        if (b.dataset.a === '1') send({ type: 'accept' }); else { send({ type: 'decline' }); busy = false; ui(); }
      }));
      break;
    }
    case 'declined': busy = false; ui(); add('sys', 'the stranger declined your bet.'); break;
    case 'ticket': lockCard(m); break;
    case 'deposit_seen': add('sys', m.who === 'you' ? 'your stake is locked in the contract.' : 'the stranger locked their stake.'); break;
    case 'cancelled': busy = false; ui(); add('sys', m.text + '. your stake is refunded automatically after the timeout.'); break;
    case 'start': play(m); break;
    case 'opponent_done': add('sys', 'the stranger finished.'); break;
    case 'final': {
      const k = m.outcome === 'won' ? 'w' : m.outcome === 'lost' ? 'l' : '';
      const pay = (m.stake * 2 * 0.98).toFixed(2);
      lastFinal = card(`<div class="big ${k}">${m.outcome === 'won' ? 'you won' : m.outcome === 'lost' ? 'you lost' : 'tie'}</div><div class="t">you ${m.you} · stranger ${m.them}<br>${m.outcome === 'won' ? `+${pay} USDC is on its way to your wallet` : m.outcome === 'lost' ? `-${m.stake} USDC` : 'both stakes go back'}</div><div class="t pay">paying out…</div>`);
      busy = false; ui();
      break;
    }
    case 'balance': $('bal').textContent = m.balance.toFixed(2); break;
    case 'paid': if (m.demo) { if (lastFinal) lastFinal.querySelector('.pay').textContent = 'paid out (play money)'; break; }
      if (lastFinal) lastFinal.querySelector('.pay').innerHTML = 'paid by the contract · ' + txLink(m.tx); refreshBal(); break;
  }
}
let lastFinal = null;

/* ---------- lock stake ---------- */
function lockCard(t) {
  busy = true; ui(); ticket = t;
  const c = card(`<div class="t">bet accepted: ${SG.GAMES[t.game].name}</div><div class="big">${t.stakeHuman} USDC</div><div class="t">lock your stake in the escrow contract. the game starts when both stakes are locked.</div><div class="row"><button class="p" id="lock">lock ${t.stakeHuman} USDC</button></div><div class="t st"></div>`);
  const st = c.querySelector('.st'), btn = c.querySelector('#lock');
  if (t.demo) c.querySelector('.t:nth-child(3)').textContent = 'lock your play money. the game starts when both stakes are locked.';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    if (t.demo) { send({ type: 'lock' }); st.textContent = 'locked · waiting for the stranger…'; return; }
    try {
      const u = new ethers.Contract(cfg.usdc, USDC_ABI, signerP);
      const stake = BigInt(t.stake);
      if ((await u.balanceOf(me)) < stake) throw new Error('not enough USDC in your wallet');
      if ((await u.allowance(me, cfg.escrow)) < stake) {
        st.textContent = 'step 1/2: allow the contract to take exactly this stake…';
        await (await u.approve(cfg.escrow, stake)).wait();
      }
      st.textContent = 'step 2/2: locking your stake…';
      const e = new ethers.Contract(cfg.escrow, ESC_ABI, signerP);
      const tx = await e.deposit(t.id, t.a, t.b, stake, t.sig);
      st.innerHTML = 'sent · ' + txLink(tx.hash);
      await tx.wait();
      st.innerHTML = 'locked · waiting for the stranger…';
      refreshBal();
    } catch (e) { st.textContent = e.shortMessage || e.message; btn.disabled = false; }
  });
}

/* ---------- games ---------- */
function play(s) {
  const G = SG.GAMES[s.game], g = G.make(s.seed);
  const c = card(`<div class="t">${G.help}</div><div class="hud"><span>you <b class="hy">0</b></span><span class="hm"></span></div><canvas class="cv" tabindex="0"></canvas>`);
  const cv = c.querySelector('canvas'), W = g.W, H = g.H, dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = W * dpr; cv.height = H * dpr; const x = cv.getContext('2d'); x.scale(dpr, dpr);
  cv.style.aspectRatio = W + '/' + H;
  cv.focus({ preventScroll: true }); scroll();
  const taps = [], P = []; let lastK = -1e9, ended = false;
  const tap = (px, py) => {
    if (Date.now() < s.at || g.done || g.k - lastK < SG.MIN_TAP_GAP) return;
    lastK = g.k; taps.push({ k: g.k, x: px, y: py });
    const hit = g.tap(px, py);
    if (hit && hit.x !== undefined) for (let i = 0; i < 10; i++) { const a = Math.random() * 6.3; P.push({ x: hit.x, y: hit.y, vx: Math.cos(a) * 120, vy: Math.sin(a) * 120, t: .5 }); }
  };
  cv.addEventListener('pointerdown', e => { e.preventDefault(); const r = cv.getBoundingClientRect(); tap((e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height); });
  cv.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); tap(-1, -1); } });
  const draw = DRAW[s.game];
  let t0 = null;
  const frame = () => {
    const now = Date.now();
    if (now < s.at) {
      draw(x, g, P);
      x.fillStyle = 'rgba(0,0,0,.45)'; x.fillRect(0, 0, W, H); x.fillStyle = '#fff'; x.font = '800 56px system-ui,sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(Math.ceil((s.at - now) / 1000), W / 2, H / 2);
      return requestAnimationFrame(frame);
    }
    if (t0 === null) t0 = s.at;
    const target = Math.floor((now - t0) / (SG.DT * 1000));
    let n = 0;
    while (g.k < target && !g.done && n++ < 240) g.step();
    for (const p of P) { p.x += p.vx / 60; p.y += p.vy / 60; p.t -= 1 / 60; }
    for (let i = P.length - 1; i >= 0; i--) if (P[i].t <= 0) P.splice(i, 1);
    draw(x, g, P);
    c.querySelector('.hy').textContent = g.score;
    c.querySelector('.hm').textContent = s.game === 'aim' ? Math.max(0, 15 - g.t).toFixed(1) + ' s' : '';
    if (g.done && !ended) { ended = true; send({ type: 'taps', taps }); add('sys', `you scored ${g.score}. waiting for the stranger…`); return; }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const DRAW = {
  aim(x, g, P) {
    x.fillStyle = '#14182b'; x.fillRect(0, 0, g.W, g.H);
    x.strokeStyle = 'rgba(255,255,255,.05)';
    for (let i = 0; i < g.W; i += 28) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, g.H); x.stroke(); }
    for (let j = 0; j < g.H; j += 28) { x.beginPath(); x.moveTo(0, j); x.lineTo(g.W, j); x.stroke(); }
    for (const o of g.T) {
      const r = g.radius(o);
      x.fillStyle = 'rgba(0,0,0,.35)'; x.beginPath(); x.arc(o.x + 3, o.y + 5, r, 0, 7); x.fill();
      [[1, '#ef4444'], [.72, '#fff'], [.46, '#ef4444'], [.2, '#fff']].forEach(([k, c]) => { x.fillStyle = c; x.beginPath(); x.arc(o.x, o.y, r * k, 0, 7); x.fill(); });
    }
    for (const p of P) { x.fillStyle = `rgba(255,210,63,${p.t * 2})`; x.fillRect(p.x - 2, p.y - 2, 4, 4); }
    x.fillStyle = '#2f5bff'; x.fillRect(0, g.H - 5, g.W * Math.min(1, g.t / g.dur), 5);
  },
  run(x, g) {
    const G = g.G, gr = x.createLinearGradient(0, 0, 0, g.H); gr.addColorStop(0, '#7cc4ff'); gr.addColorStop(1, '#d8f0ff'); x.fillStyle = gr; x.fillRect(0, 0, g.W, g.H);
    x.fillStyle = '#ffd23f'; x.beginPath(); x.arc(g.W - 50, 44, 22, 0, 7); x.fill();
    x.fillStyle = '#fff'; for (let i = 0; i < 4; i++) { const cx = ((i * 140 - g.dist * .15) % (g.W + 120) + g.W + 120) % (g.W + 120) - 60, cy = 30 + i * 18; x.beginPath(); x.ellipse(cx, cy, 34, 12, 0, 0, 7); x.ellipse(cx + 16, cy - 8, 20, 12, 0, 0, 7); x.fill(); }
    x.fillStyle = '#c9a46a'; x.fillRect(0, G, g.W, g.H - G); x.fillStyle = '#8a6a3a'; for (let i = -(g.dist % 40); i < g.W; i += 40) x.fillRect(i, G + 12, 18, 4);
    x.fillStyle = '#5b8c3a'; x.fillRect(0, G, g.W, 5);
    for (const o of g.O) { x.fillStyle = '#b4793d'; x.fillRect(o.x, G - o.h, o.w, o.h); x.strokeStyle = '#7a4f22'; x.lineWidth = 2; x.strokeRect(o.x + 1, G - o.h + 1, o.w - 2, o.h - 2); x.beginPath(); x.moveTo(o.x + 2, G - o.h + 2); x.lineTo(o.x + o.w - 2, G - 2); x.stroke(); }
    const bx = 50, by = g.py;
    x.fillStyle = 'rgba(0,0,0,.18)'; x.beginPath(); x.ellipse(bx + 13, G + 2, 12 * (1 - (G - by) / 300), 3, 0, 0, 7); x.fill();
    x.fillStyle = g.done ? '#e5484d' : '#2f5bff'; x.beginPath(); x.roundRect(bx, by - 30, 26, 30, 8); x.fill();
    x.fillStyle = '#fff'; x.fillRect(bx + 15, by - 24, 7, 7); x.fillStyle = '#111'; x.fillRect(bx + 18, by - 22, 3, 3);
    const leg = by >= G - .5 ? Math.sin(g.dist / 8) * 4 : 0; x.fillStyle = '#1f3fd0'; x.fillRect(bx + 5, by - 2, 6, 4 + leg); x.fillRect(bx + 15, by - 2, 6, 4 - leg);
  },
  stack(x, g) {
    const bh = g.bh, cam = Math.max(0, (g.B.length + 2) * bh - (g.H - 80));
    const yOf = lv => g.H - 20 - (lv + 1) * bh + cam, col = i => `hsl(${(220 + i * 14) % 360} 75% 58%)`;
    const gr = x.createLinearGradient(0, 0, 0, g.H); gr.addColorStop(0, '#1b1f3a'); gr.addColorStop(1, '#3a2f6b'); x.fillStyle = gr; x.fillRect(0, 0, g.W, g.H);
    x.fillStyle = 'rgba(255,255,255,.6)'; for (let i = 0; i < 20; i++) x.fillRect((i * 97) % g.W, (i * 53 + cam * .3) % g.H, 2, 2);
    x.fillStyle = '#2a2f52'; x.fillRect(0, g.H - 20 + cam, g.W, 20);
    g.B.forEach((b, i) => { const y = yOf(i); x.fillStyle = col(i); x.fillRect(b.x, y, b.w, bh); x.fillStyle = 'rgba(255,255,255,.25)'; x.fillRect(b.x, y, b.w, 4); x.fillStyle = 'rgba(0,0,0,.2)'; x.fillRect(b.x, y + bh - 4, b.w, 4); });
    for (const f of g.fall) { x.globalAlpha = .35; x.fillStyle = col(f.lv); x.fillRect(f.x, yOf(f.lv), f.w, bh); x.globalAlpha = 1; }
    if (!g.over) { const y = yOf(g.B.length); x.fillStyle = col(g.B.length); x.fillRect(g.cur.x, y, g.cur.w, bh); x.fillStyle = 'rgba(255,255,255,.25)'; x.fillRect(g.cur.x, y, g.cur.w, 4); }
  },
};

/* ---------- controls ---------- */
$('next').addEventListener('click', () => { paired = false; ui(); send({ type: 'find' }); });
$('f').addEventListener('submit', e => { e.preventDefault(); const v = $('inp').value.trim(); if (!v || !paired) return; add('m me', v); $('inp').value = ''; send({ type: 'chat', text: v }); });
$('bet').addEventListener('click', () => {
  const stake = +$('stake').value;
  busy = true; ui();
  const c = card(`<div class="t">your bet: ${stake} USDC. pick a game</div><div class="row">${Object.entries(SG.GAMES).map(([k, g]) => `<button data-g="${k}">${g.name}</button>`).join('')}<button data-g="x">never mind</button></div>`);
  c.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    c.querySelectorAll('button').forEach(x => x.disabled = true);
    if (b.dataset.g === 'x') { busy = false; ui(); return; }
    const game = b.dataset.g;
    send({ type: 'propose', game, stake });
    add('sys', `you challenge the stranger: ${stake} USDC on ${SG.GAMES[game].name}. waiting for an answer…`);
  }));
});

boot();
}
