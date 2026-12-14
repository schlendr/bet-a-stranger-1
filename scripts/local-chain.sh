#!/usr/bin/env bash
# Starts a local test chain (anvil), deploys Mock USDC + StrangerEscrow, writes server/.env
# Needs Foundry (anvil, forge, cast). Usage: ./scripts/local-chain.sh
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=http://127.0.0.1:8545
# anvil default accounts (public test keys, never use them on a real network)
DEPLOYER=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
SIGNER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
SIGNER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
FEE=0x90F79bf6EB2c4f870365E785982E1f101E93b906
if ! cast chain-id --rpc-url $RPC >/dev/null 2>&1; then
  anvil --silent --block-time 1 > /tmp/anvil.log 2>&1 &
  sleep 2
fi
cd contracts
USDC=$(forge create test/MockUSDC.sol:MockUSDC --rpc-url $RPC --private-key $DEPLOYER --broadcast | awk '/Deployed to/{print $3}')
ESC=$(forge create src/StrangerEscrow.sol:StrangerEscrow --rpc-url $RPC --private-key $DEPLOYER --broadcast \
  --constructor-args $USDC $SIGNER $FEE 1000000 100000000 | awk '/Deployed to/{print $3}')
# give the first 6 anvil accounts 100 test USDC each
for A in 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc 0x976EA74026E726554dB657fA54763abd0C3a0aa9 0x14dC79964da2C08b23698B3D3cc7Ca32193d9955; do
  cast send $USDC "mint(address,uint256)" $A 100000000 --rpc-url $RPC --private-key $DEPLOYER >/dev/null
done
cd ..
cat > server/.env <<ENV
RPC_URL=$RPC
PUBLIC_RPC_URL=$RPC
CHAIN_ID=31337
ESCROW_ADDRESS=$ESC
USDC_ADDRESS=$USDC
SIGNER_KEY=$SIGNER_KEY
EXPLORER_URL=
STAKES=1,5,10
POLL_MS=1000
ENV
echo "USDC $USDC"
echo "ESCROW $ESC"
