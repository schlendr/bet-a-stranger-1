// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/StrangerEscrow.sol";
import "./MockUSDC.sol";

contract StrangerEscrowTest is Test {
    StrangerEscrow esc;
    MockUSDC usdc;
    uint256 signerKey = 0xA11CE;
    address signer;
    address fee = address(0xFEE);
    address a = address(0xA);
    address b = address(0xB);
    address eve = address(0xE);
    bytes32 id = keccak256("match-1");
    uint128 stake = 5e6;

    function setUp() public {
        signer = vm.addr(signerKey);
        usdc = new MockUSDC();
        esc = new StrangerEscrow(IERC20(address(usdc)), signer, fee, 1e6, 100e6);
        address[3] memory ps = [a, b, eve];
        for (uint256 i; i < 3; i++) {
            usdc.mint(ps[i], 100e6);
            vm.prank(ps[i]);
            usdc.approve(address(esc), type(uint256).max);
        }
    }

    function sign(bytes32 h) internal view returns (bytes memory) {
        bytes32 d = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, d);
        return abi.encodePacked(r, s, v);
    }

    function ticket() internal view returns (bytes memory) { return sign(esc.ticketHash(id, a, b, stake)); }

    function lock() internal {
        bytes memory t = ticket();
        vm.prank(a); esc.deposit(id, a, b, stake, t);
        vm.prank(b); esc.deposit(id, a, b, stake, t);
    }

    function testWinnerGetsPotMinusFee() public {
        lock();
        assertEq(usdc.balanceOf(address(esc)), 10e6);
        esc.settle(id, a, sign(esc.resultHash(id, a)));
        assertEq(usdc.balanceOf(a), 100e6 - 5e6 + 9.8e6);
        assertEq(usdc.balanceOf(b), 95e6);
        assertEq(usdc.balanceOf(fee), 0.2e6);
        assertEq(usdc.balanceOf(address(esc)), 0);
    }

    function testTieRefundsBoth() public {
        lock();
        esc.settle(id, address(0), sign(esc.resultHash(id, address(0))));
        assertEq(usdc.balanceOf(a), 100e6);
        assertEq(usdc.balanceOf(b), 100e6);
    }

    function testCannotSettleTwice() public {
        lock();
        bytes memory r = sign(esc.resultHash(id, a));
        esc.settle(id, a, r);
        vm.expectRevert(StrangerEscrow.BadState.selector);
        esc.settle(id, a, r);
    }

    function testForgedResultRejected() public {
        lock();
        bytes32 d = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", esc.resultHash(id, b)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, d);
        vm.expectRevert(StrangerEscrow.BadSignature.selector);
        esc.settle(id, b, abi.encodePacked(r, s, v));
    }

    function testStrangerCannotTakeASeat() public {
        bytes memory t = ticket();
        vm.prank(eve);
        vm.expectRevert(StrangerEscrow.NotPlayer.selector);
        esc.deposit(id, a, b, stake, t);
        vm.prank(eve);
        vm.expectRevert(StrangerEscrow.BadSignature.selector);
        esc.deposit(id, a, eve, stake, t);
    }

    function testCannotSettleBeforeBothPaid() public {
        bytes memory t = ticket();
        vm.prank(a); esc.deposit(id, a, b, stake, t);
        bytes memory r = sign(esc.resultHash(id, a));
        vm.expectRevert(StrangerEscrow.BadState.selector);
        esc.settle(id, a, r);
    }

    function testNoShowRefund() public {
        bytes memory t = ticket();
        vm.prank(a); esc.deposit(id, a, b, stake, t);
        vm.expectRevert(StrangerEscrow.TooEarly.selector);
        esc.refund(id);
        vm.warp(block.timestamp + 11 minutes);
        esc.refund(id);
        assertEq(usdc.balanceOf(a), 100e6);
        vm.prank(b);
        vm.expectRevert(StrangerEscrow.BadState.selector);
        esc.deposit(id, a, b, stake, t);
    }

    function testStuckMatchRefund() public {
        lock();
        vm.warp(block.timestamp + 61 minutes);
        esc.refund(id);
        assertEq(usdc.balanceOf(a), 100e6);
        assertEq(usdc.balanceOf(b), 100e6);
    }

    function testDoubleDepositRejected() public {
        bytes memory t = ticket();
        vm.prank(a); esc.deposit(id, a, b, stake, t);
        vm.prank(a);
        vm.expectRevert(StrangerEscrow.BadState.selector);
        esc.deposit(id, a, b, stake, t);
    }

    function testStakeLimits() public {
        uint128 big = 500e6;
        bytes memory t = sign(esc.ticketHash(id, a, b, big));
        vm.prank(a);
        vm.expectRevert(StrangerEscrow.StakeOutOfRange.selector);
        esc.deposit(id, a, b, big, t);
    }
}
