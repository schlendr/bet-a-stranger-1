// End-to-end test against a local chain: two wallets find each other, chat, bet, lock stakes,
// play target rush (A taps well, B taps badly) and the server pays A automatically.
// Run: ./scripts/local-chain.sh && (node server/server.js &) && node scripts/e2e.js
require('../server/node_modules/dotenv').config({ path: __dirname + '/../server/.env' });
const WebSocket = require('../server/node_modules/ws');
const { ethers } = require('../server/node_modules/ethers');
const SG = require('../shared/games.js');
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const KEYS = ['0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a'];
const usdcAbi = ['function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)'];
const escAbi = ['function deposit(bytes32,address,address,uint128,bytes)'];

function client(key, name, skill) {
  const w = new ethers.Wallet(key, provider);
  const ws = new WebSocket('ws://localhost:' + (process.env.PORT || 8787));
  const inbox = [];
  const c = { w, ws, name, inbox, send: m => ws.send(JSON.stringify(m)) };
  c.wait = (type, ms = 60000) => new Promise((res, rej) => {
    const t0 = Date.now();
    (function chk() {
      const i = inbox.findIndex(m => m.type === type);
      if (i >= 0) return res(inbox.splice(i, 1)[0]);
      if (Date.now() - t0 > ms) return rej(new Error(name + ' timeout waiting ' + type));
      setTimeout(chk, 50);
    })();
  });
  ws.on('message', d => { const m = JSON.parse(d); inbox.push(m); if (m.type === 'error') console.log(name, 'ERROR', m.text); });
  c.play = async start => {
    // play in real time like a browser would: step at 120 Hz, tap when a target is visible
    const g = SG.GAMES[start.game].make(start.seed); const taps = []; let last = -99;
    while (Date.now() < start.at) await new Promise(r => setTimeout(r, 10));
    const t0 = Date.now();
    while (!g.done) {
      const target = Math.floor((Date.now() - t0) / (SG.DT * 1000));
      while (g.k < target && !g.done) {
        if (g.T && g.T.length && g.k - last >= 30 && Math.random() < skill) { const o = g.T[0]; taps.push({ k: g.k, x: o.x, y: o.y }); g.tap(o.x, o.y); last = g.k; }
        g.step();
      }
      await new Promise(r => setTimeout(r, 15));
    }
    c.send({ type: 'taps', taps });
    return g.score;
  };
  return c;
}

(async () => {
  const A = client(KEYS[0], 'A', 0.08), B = client(KEYS[1], 'B', 0.004);
  for (const c of [A, B]) {
    const { nonce } = await c.wait('nonce');
    c.send({ type: 'auth', address: c.w.address, sig: await c.w.signMessage(`bet a stranger login\nnonce: ${nonce}`) });
    await c.wait('authed');
    c.send({ type: 'find' });
  }
  await A.wait('paired'); await B.wait('paired');
  A.send({ type: 'chat', text: 'hey stranger' });
  console.log('B got chat:', (await B.wait('chat')).text);

  A.send({ type: 'propose', game: 'aim', stake: 5 });
  const prop = await B.wait('proposal'); console.log('B got proposal', prop.game, prop.stake);
  B.send({ type: 'accept' });
  const tA = await A.wait('ticket'); await B.wait('ticket');

  const usdc = new ethers.Contract(process.env.USDC_ADDRESS, usdcAbi, provider);
  const before = { A: await usdc.balanceOf(A.w.address), B: await usdc.balanceOf(B.w.address) };
  for (const c of [A, B]) {
    const nm = new ethers.NonceManager(c.w); const u = usdc.connect(nm), e = new ethers.Contract(process.env.ESCROW_ADDRESS, escAbi, nm);
    await (await u.approve(process.env.ESCROW_ADDRESS, tA.stake)).wait();
    await (await e.deposit(tA.id, tA.a, tA.b, tA.stake, tA.sig)).wait();
  }
  const sA = await A.wait('start'), sB = await B.wait('start');
  console.log('game started, playing 15 s…');
  const [scA, scB] = await Promise.all([A.play(sA), B.play(sB)]);
  const fA = await A.wait('final'), fB = await B.wait('final');
  console.log('local scores', scA, scB, '| server says A', fA.outcome, fA.you, ':', fA.them, '| B', fB.outcome);
  const paid = await A.wait('paid', 30000);
  const after = { A: await usdc.balanceOf(A.w.address), B: await usdc.balanceOf(B.w.address) };
  console.log('payout tx', paid.tx);
  console.log('A change', ethers.formatUnits(after.A - before.A, 6), 'USDC, B change', ethers.formatUnits(after.B - before.B, 6), 'USDC');
  const ok = fA.outcome === 'won' ? after.A - before.A === 4800000n && after.B - before.B === -5000000n
    : fA.outcome === 'lost' ? after.B - before.B === 4800000n : after.A === before.A;
  console.log(ok ? 'E2E PASS' : 'E2E FAIL');
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
