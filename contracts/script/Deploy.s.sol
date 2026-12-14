// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/StrangerEscrow.sol";

/// forge script script/Deploy.s.sol --rpc-url $RPC_URL --private-key $DEPLOYER_KEY --broadcast
/// env: USDC_ADDRESS, SIGNER_ADDRESS, FEE_RECIPIENT
contract Deploy is Script {
    function run() external {
        vm.startBroadcast();
        StrangerEscrow e = new StrangerEscrow(
            IERC20(vm.envAddress("USDC_ADDRESS")),
            vm.envAddress("SIGNER_ADDRESS"),
            vm.envAddress("FEE_RECIPIENT"),
            1e6,   // min 1 USDC
            100e6  // max 100 USDC
        );
        vm.stopBroadcast();
        console.log("StrangerEscrow:", address(e));
    }
}
