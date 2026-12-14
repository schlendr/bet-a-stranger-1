# bet a stranger

Anonymer Chat mit einem zufälligen Fremden. Man fordert ihn zu einem Minigame heraus, beide setzen USDC,
und der **Smart Contract zahlt den Gewinner automatisch aus** (Pott minus 2 % Gebühr).

## Spielgeld-Modus (ohne Blockchain)

Ist `ESCROW_ADDRESS` nicht gesetzt, läuft der Server im **Spielgeld-Modus**: Jeder startet mit 100 Fake-USDC,
Wetten, Auszahlung und 2 % Gebühr laufen wie echt, nur im Speicher des Servers. Die Fremden sind echte Menschen.

**Deploy auf Render mit einem Klick:**
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/schlendr/bet-a-stranger-1)

Lokal: `cd server && npm install && node server.js` → http://localhost:8787

## So fließt das Geld (echte Version)

```
Spieler A ──USDC──┐
                  ├──▶ StrangerEscrow (Contract) ──▶ Gewinner bekommt 2× Einsatz − 2 %
Spieler B ──USDC──┘                              └─▶ 2 % an FEE_RECIPIENT
```

- Der **Server hält nie Spielergeld**. Er signiert nur:
  1. ein *Ticket*, das zwei Wallets und den Einsatz an eine Match-ID bindet (kein Dritter kann sich reinschummeln),
  2. das *Ergebnis*. Danach schickt der Server selbst `settle()` und der Contract überweist an den Gewinner.
- Unentschieden: Beide bekommen ihren Einsatz zurück, keine Gebühr.
- Zahlt der Gegner nicht ein: Nach 10 Minuten kann `refund()` aufgerufen werden (der Server macht das automatisch).
- Kommt nie ein Ergebnis: Nach 1 Stunde kann jeder `refund()` aufrufen, und beide bekommen ihr Geld zurück.

## Spiele und Schummelschutz

Target rush, jump run und stack tower sind **deterministisch** (`shared/games.js`). Der Server schickt allen
denselben Zufallswert (Seed). Der Browser schickt nur die Tipp-Zeitpunkte, und der Server spielt das Spiel damit
nach und berechnet die Punkte selbst. Ein manipulierter Punktestand im Browser bringt also nichts.
Ergebnisse, die früher ankommen, als das Spiel dauern kann, werden abgelehnt.

**Grenze:** Ein Bot, der den Seed kennt, könnte perfekt spielen. Vor dem Echtgeld-Betrieb braucht es
Bot-Erkennung (Tipp-Muster, Reaktionszeiten) oder Spiele, die komplett auf dem Server laufen.

## Ordner

| Ordner | Inhalt |
|---|---|
| `contracts/` | `StrangerEscrow.sol`, Tests (Foundry), Deploy-Skript |
| `server/` | Node-Server: Login per Wallet-Signatur, Matchmaking, Chat, Ergebnis, Auszahlung |
| `shared/` | Spiel-Logik, die Browser und Server gemeinsam nutzen |
| `public/` | Die Website |
| `scripts/` | Lokale Testkette und End-to-End-Test |

## Lokal testen (ohne echtes Geld)

Voraussetzung: Node 18+ und [Foundry](https://book.getfoundry.sh/getting-started/installation).

```bash
cd contracts && forge install foundry-rs/forge-std --no-git && forge test && cd ..
cd server && npm install && cd ..
./scripts/local-chain.sh          # startet anvil, deployt Mock-USDC + Escrow, schreibt server/.env
node server/server.js             # http://localhost:8787
node scripts/e2e.js               # zwei Test-Wallets spielen gegeneinander, Gewinner wird ausgezahlt
```

Im Browser: MetaMask auf `http://127.0.0.1:8545` (Chain-ID 31337) und einen der anvil-Testschlüssel importieren.

## Auf Base Sepolia (Testnetz) starten

1. Zwei Wallets anlegen: **Deployer** und **Server-Signer**. Beide brauchen etwas Sepolia-ETH auf Base (Faucet).
2. Contract deployen:
   ```bash
   cd contracts
   USDC_ADDRESS=0x036CbD53842c5426634e7929541eC2318f3dCF7e \
   SIGNER_ADDRESS=<adresse des server-signers> \
   FEE_RECIPIENT=<deine wallet für die 2 %> \
   forge script script/Deploy.s.sol --rpc-url https://sepolia.base.org --private-key <deployer key> --broadcast
   ```
3. `server/.env.example` nach `server/.env` kopieren, `ESCROW_ADDRESS` und `SIGNER_KEY` eintragen.
4. `cd server && npm install && node server.js`
5. Für andere Leute: auf einen Server (z. B. Render, Fly.io, VPS) mit HTTPS stellen. WebSockets müssen durchgereicht werden.
6. Test-USDC: https://faucet.circle.com

## Bevor echtes Geld fließt

- **Lizenz:** Online-Spiele um Geld brauchen in Deutschland eine Erlaubnis der GGL. Ohne Lizenz ist der Betrieb strafbar (§ 284 StGB).
- **Audit** des Contracts durch Fachleute.
- **Altersprüfung (18+)** und Sperrabgleich (OASIS) sind für lizenzierte Anbieter Pflicht.
- Server-Signer-Schlüssel sicher aufbewahren (z. B. KMS). Wer ihn hat, kann Ergebnisse fälschen.
