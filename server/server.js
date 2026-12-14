// bet a stranger: matchmaking, anonymous chat, game verification and automatic payout.
// The server never holds player funds. It signs tickets and results for the escrow contract
// and submits the settle transaction itself, so the winner is paid without doing anything.
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { ethers } = require('ethers');
const SG = require('../shared/games.js');

const cfg = {
  port: +(process.env.PORT || 8787),
  rpc: process.env.RPC_URL,
  chainId: +process.env.CHAIN_ID,
  escrow: process.env.ESCROW_ADDRESS,
  usdc: process.env.USDC_ADDRESS,
  explorer: process.env.EXPLORER_URL || '',
  stakes: (process.env.STAKES || '1,5,10').split(',').map(Number),
  pollMs: +(process.env.POLL_MS || 3000),
};
// DEMO mode: no ESCROW_ADDRESS set -> play money held in server memory, no blockchain at all.
cfg.demo = !cfg.escrow;
cfg.demoStart = +(process.env.DEMO_START_BALANCE || 100);
if (!cfg.demo) {
  for (const k of ['rpc', 'chainId', 'escrow', 'usdc']) if (!cfg[k]) throw new Error('missing env for ' + k);
  if (!process.env.SIGNER_KEY) throw new Error('missing env SIGNER_KEY');
}
const provider = cfg.demo ? null : new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId);
const signer = cfg.demo ? ethers.Wallet.createRandom() : new ethers.Wallet(process.env.SIGNER_KEY, provider);
const ESCROW_ABI = [
  'function matches(bytes32) view returns (address a, address b, uint128 stake, uint64 updatedAt, uint8 state, bool paidA, bool paidB)',
  'function settle(bytes32 id, address winner, bytes resultSig)',
  'function refund(bytes32 id)',
  'function joinTimeout() view returns (uint64)',
  'function signer() view returns (address)',
];
const escrow = cfg.demo ? null : new ethers.Contract(cfg.escrow, ESCROW_ABI, new ethers.NonceManager(signer));
const demoBal = new Map(); // demo token -> play-money balance (cents)
const cents = x => Math.round(x * 100);
const coder = ethers.AbiCoder.defaultAbiCoder();
const ticketHash = (id, a, b, stake) => ethers.keccak256(coder.encode(
  ['string', 'uint256', 'address', 'bytes32', 'address', 'address', 'uint128'],
  ['TICKET', cfg.chainId, cfg.escrow, id, a, b, stake]));
const resultHash = (id, winner) => ethers.keccak256(coder.encode(
  ['string', 'uint256', 'address', 'bytes32', 'address'], ['RESULT', cfg.chainId, cfg.escrow, id, winner]));
const signHash = h => signer.signMessage(ethers.getBytes(h));
const log = (...a) => console.log(new Date().toISOString(), ...a);

// one tx at a time from the server wallet keeps nonces simple
let txChain = Promise.resolve();
const sendTx = fn => (txChain = txChain.then(fn, fn));

/* ---------- static files ---------- */
const PUB = path.join(__dirname, '..', 'public');
const FILES = {
  '/shared/games.js': path.join(__dirname, '..', 'shared', 'games.js'),
  '/vendor/ethers.umd.min.js': path.join(__dirname, 'node_modules', 'ethers', 'dist', 'ethers.umd.min.js'),
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/config.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ demo: cfg.demo, chainId: cfg.chainId, escrow: cfg.escrow, usdc: cfg.usdc, explorer: cfg.explorer, stakes: cfg.stakes, rpc: process.env.PUBLIC_RPC_URL || '' }));
  }
  let file = FILES[url] || path.join(PUB, url === '/' ? 'index.html' : url);
  if (!file.startsWith(PUB) && !Object.values(FILES).includes(file)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
});

/* ---------- players, queue, matches ---------- */
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });
let queue = [];
const matches = new Map(); // id -> match

const send = (p, msg) => { if (p && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg)); };
const other = p => p.partner;

function unpair(p, reason) {
  const o = p.partner;
  if (!o) return;
  p.partner = null; o.partner = null; p.proposal = null; o.proposal = null;
  send(o, { type: 'left', reason });
}
function enqueue(p) {
  queue = queue.filter(q => q !== p && q.ws.readyState === 1);
  // never pair the same wallet with itself
  const i = queue.findIndex(q => q.addr !== p.addr);
  if (i >= 0) {
    const o = queue.splice(i, 1)[0];
    p.partner = o; o.partner = p;
    send(p, { type: 'paired' }); send(o, { type: 'paired' });
  } else {
    queue.push(p);
    send(p, { type: 'waiting' });
  }
}

wss.on('connection', ws => {
  const p = { ws, addr: null, nonce: crypto.randomBytes(16).toString('hex'), partner: null, proposal: null, match: null, lastChat: 0 };
  send(p, { type: 'nonce', nonce: p.nonce });

  ws.on('message', async raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    try { await handle(p, m); } catch (e) { log('handler error', e.message); send(p, { type: 'error', text: 'server error' }); }
  });
  ws.on('close', () => {
    queue = queue.filter(q => q !== p);
    if (!p.match) unpair(p, 'disconnected');
  });
});

const loginMessage = nonce => `bet a stranger login\nnonce: ${nonce}`;

async function handle(p, m) {
  if (m.type === 'auth_demo' && cfg.demo) {
    const token = String(m.token || '').slice(0, 64);
    if (!/^[a-f0-9]{32,64}$/.test(token)) return send(p, { type: 'error', text: 'bad token' });
    if (!demoBal.has(token)) demoBal.set(token, cents(cfg.demoStart));
    p.token = token;
    p.addr = 'demo-' + crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
    return send(p, { type: 'authed', demo: true, balance: demoBal.get(token) / 100 });
  }
  if (m.type === 'refill' && cfg.demo && p.token) {
    if (demoBal.get(p.token) < cents(1)) demoBal.set(p.token, cents(cfg.demoStart));
    return send(p, { type: 'balance', balance: demoBal.get(p.token) / 100 });
  }
  if (m.type === 'auth') {
    if (cfg.demo) return;
    const addr = ethers.verifyMessage(loginMessage(p.nonce), m.sig);
    if (addr.toLowerCase() !== String(m.address).toLowerCase()) return send(p, { type: 'error', text: 'login failed' });
    p.addr = addr;
    return send(p, { type: 'authed', address: addr });
  }
  if (!p.addr) return send(p, { type: 'error', text: 'connect your wallet first' });

  switch (m.type) {
    case 'find':
      if (p.match) return;
      unpair(p, 'next');
      return enqueue(p);
    case 'chat': {
      const o = other(p); if (!o) return;
      const now = Date.now(); if (now - p.lastChat < 300) return; p.lastChat = now;
      const text = String(m.text || '').slice(0, 300).trim(); if (!text) return;
      return send(o, { type: 'chat', text });
    }
    case 'propose': {
      const o = other(p); if (!o || p.match || o.match) return;
      if (!SG.GAMES[m.game] || !cfg.stakes.includes(+m.stake)) return send(p, { type: 'error', text: 'invalid bet' });
      p.proposal = { game: m.game, stake: +m.stake };
      return send(o, { type: 'proposal', game: m.game, stake: +m.stake });
    }
    case 'decline': {
      const o = other(p); if (!o || !o.proposal) return;
      o.proposal = null; return send(o, { type: 'declined' });
    }
    case 'accept': {
      const o = other(p); if (!o || !o.proposal || p.match || o.match) return;
      return createMatch(o, p, o.proposal);
    }
    case 'lock': {
      const mt = p.match; if (!cfg.demo || !mt || mt.phase !== 'deposit') return;
      const side = mt.a === p ? 'A' : 'B';
      if (mt['paid' + side]) return;
      const c = cents(mt.stakeHuman);
      if (demoBal.get(p.token) < c) return send(p, { type: 'error', text: 'not enough play money' });
      demoBal.set(p.token, demoBal.get(p.token) - c); mt['paid' + side] = true;
      send(p, { type: 'balance', balance: demoBal.get(p.token) / 100 });
      send(p, { type: 'deposit_seen', who: 'you' }); send(other(p), { type: 'deposit_seen', who: 'them' });
      if (mt.paidA && mt.paidB) startGame(mt);
      return;
    }
    case 'taps': {
      const mt = p.match; if (!mt || mt.phase !== 'playing') return;
      const side = mt.a === p ? 'A' : 'B';
      if (mt['taps' + side]) return;
      const taps = Array.isArray(m.taps) ? m.taps.slice(0, 2000) : [];
      // results cannot arrive before the game could actually have been played that long
      const maxK = taps.reduce((x, t) => Math.max(x, Number.isInteger(t && t.k) ? t.k : 0), 0);
      const minMs = mt.game === 'aim' ? 15000 : maxK * SG.DT * 1000;
      if (Date.now() < mt.startAt + minMs - 1000) return send(p, { type: 'error', text: 'result sent too early' });
      mt['taps' + side] = taps;
      send(other(p), { type: 'opponent_done' });
      if (mt.tapsA && mt.tapsB) finishMatch(mt);
      return;
    }
  }
}

async function createMatch(A, B, prop) {
  const id = ethers.hexlify(crypto.randomBytes(32));
  const stake = ethers.parseUnits(String(prop.stake), 6);
  const sig = cfg.demo ? '' : await signHash(ticketHash(id, A.addr, B.addr, stake));
  const mt = { id, a: A, b: B, game: prop.game, stake, stakeHuman: prop.stake, phase: 'deposit', created: Date.now(), tapsA: null, tapsB: null };
  matches.set(id, mt); A.match = mt; B.match = mt; A.proposal = null;
  const ticket = { id, a: A.addr, b: B.addr, stake: stake.toString(), sig, game: prop.game, stakeHuman: prop.stake };
  if (cfg.demo) ticket.demo = true;
  send(A, { type: 'ticket', ...ticket }); send(B, { type: 'ticket', ...ticket });
  log('match', id, prop.game, prop.stake, 'USDC');
  if (cfg.demo) {
    // whoever locked gets play money back if the other never locks within 2 minutes
    setTimeout(() => {
      if (mt.phase !== 'deposit') return;
      mt.phase = 'cancelled';
      for (const [p, paid] of [[mt.a, mt.paidA], [mt.b, mt.paidB]]) {
        if (paid) demoBal.set(p.token, demoBal.get(p.token) + cents(mt.stakeHuman));
        p.match = null;
        send(p, { type: 'cancelled', text: 'the bet was not locked in time' });
        send(p, { type: 'balance', balance: demoBal.get(p.token) / 100 });
      }
    }, 120000);
    return;
  }
  watchDeposits(mt);
}

async function watchDeposits(mt) {
  let joinTimeout = 600;
  try { joinTimeout = Number(await escrow.joinTimeout()); } catch {}
  const deadline = mt.created + joinTimeout * 1000;
  let seenA = false, seenB = false;
  while (mt.phase === 'deposit') {
    await new Promise(r => setTimeout(r, cfg.pollMs));
    let m;
    try { m = await escrow.matches(mt.id); } catch (e) { log('poll error', e.message); continue; }
    if (m.paidA && !seenA) { seenA = true; send(mt.a, { type: 'deposit_seen', who: 'you' }); send(mt.b, { type: 'deposit_seen', who: 'them' }); }
    if (m.paidB && !seenB) { seenB = true; send(mt.b, { type: 'deposit_seen', who: 'you' }); send(mt.a, { type: 'deposit_seen', who: 'them' }); }
    if (Number(m.state) === 2) return startGame(mt);
    if (Date.now() > deadline) {
      mt.phase = 'cancelled';
      for (const p of [mt.a, mt.b]) { p.match = null; send(p, { type: 'cancelled', text: 'the stranger did not lock their stake in time' }); }
      if (Number(m.state) === 1) {
        // contract allows refund only after joinTimeout since the last deposit
        setTimeout(() => sendTx(() => escrow.refund(mt.id).then(tx => tx.wait()).then(() => log('refunded', mt.id)).catch(e => log('refund failed', mt.id, e.shortMessage || e.message))), joinTimeout * 1000 + 15000);
      }
      return;
    }
  }
}

function startGame(mt) {
  mt.phase = 'playing';
  mt.seed = crypto.randomBytes(4).readUInt32BE(0);
  const at = Date.now() + 3500;
  mt.startAt = at;
  for (const p of [mt.a, mt.b]) send(p, { type: 'start', id: mt.id, game: mt.game, seed: mt.seed, at });
  // a player who never reports scores 0 after this time
  const limit = mt.game === 'aim' ? 15 : mt.game === 'run' ? 120 : 180;
  mt.timer = setTimeout(() => finishMatch(mt), 3500 + limit * 1000 + 20000);
}

async function finishMatch(mt) {
  if (mt.phase !== 'playing') return;
  mt.phase = 'settling';
  clearTimeout(mt.timer);
  const sa = SG.replay(mt.game, mt.seed, mt.tapsA || []);
  const sb = SG.replay(mt.game, mt.seed, mt.tapsB || []);
  const winner = sa === sb ? ethers.ZeroAddress : sa > sb ? mt.a.addr : mt.b.addr;
  if (cfg.demo) {
    const pot = cents(mt.stakeHuman) * 2, fee = Math.round(pot * 0.02);
    if (sa === sb) for (const p of [mt.a, mt.b]) demoBal.set(p.token, demoBal.get(p.token) + cents(mt.stakeHuman));
    else { const w = sa > sb ? mt.a : mt.b; demoBal.set(w.token, demoBal.get(w.token) + pot - fee); }
    log('result', mt.id, sa, sb);
    const tellD = (p, you, them) => {
      send(p, { type: 'final', you, them, outcome: you === them ? 'tie' : you > them ? 'won' : 'lost', stake: mt.stakeHuman });
      send(p, { type: 'paid', demo: true }); send(p, { type: 'balance', balance: demoBal.get(p.token) / 100 });
    };
    tellD(mt.a, sa, sb); tellD(mt.b, sb, sa);
    mt.phase = 'done';
    for (const p of [mt.a, mt.b]) { p.match = null; if (p.ws.readyState !== 1 && p.partner) unpair(p, 'disconnected'); }
    return;
  }
  const sig = await signHash(resultHash(mt.id, winner));
  log('result', mt.id, sa, sb, winner);
  const tell = (p, you, them, tx) => send(p, { type: 'final', you, them, outcome: you === them ? 'tie' : you > them ? 'won' : 'lost', tx, stake: mt.stakeHuman, sig, winner });
  tell(mt.a, sa, sb, null); tell(mt.b, sb, sa, null);
  sendTx(async () => {
    for (let i = 0; i < 3; i++) {
      try {
        const tx = await escrow.settle(mt.id, winner, sig);
        await tx.wait();
        log('settled', mt.id, tx.hash);
        for (const p of [mt.a, mt.b]) send(p, { type: 'paid', tx: tx.hash });
        break;
      } catch (e) {
        log('settle failed', mt.id, e.shortMessage || e.message);
        await new Promise(r => setTimeout(r, 4000));
      }
    }
  });
  mt.phase = 'done';
  for (const p of [mt.a, mt.b]) { p.match = null; if (p.ws.readyState !== 1 && p.partner) unpair(p, 'disconnected'); }
}

(async () => {
  if (cfg.demo) return server.listen(cfg.port, () => log(`bet a stranger (DEMO, play money) on http://localhost:${cfg.port}`));
  const onchainSigner = await escrow.signer().catch(() => null);
  if (onchainSigner && onchainSigner.toLowerCase() !== signer.address.toLowerCase()) {
    console.warn(`WARNING: escrow signer is ${onchainSigner}, but SIGNER_KEY is ${signer.address}. Payouts will fail.`);
  }
  server.listen(cfg.port, () => log(`bet a stranger on http://localhost:${cfg.port}  signer ${signer.address}`));
})();
