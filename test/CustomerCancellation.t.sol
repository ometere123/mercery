// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {CommerceKernelCancellationCandidate as CommerceKernel} from "../contracts/CommerceKernelCancellationCandidate.sol";
import {ReleaseGateToken} from "./ReleaseGateGaps.t.sol";

interface VmCancellation {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address sender) external;
    function expectRevert(bytes4 selector) external;
    function warp(uint256 timestamp) external;
}

contract CustomerCancellationTest {
    VmCancellation private constant vm =
        VmCancellation(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant ORDER = keccak256("order");
    bytes32 private constant DELIVERY = keccak256("report");
    address private constant MILESTONE_RECIPIENT = address(0xA11CE);
    bytes32 private constant TYPEHASH = keccak256(
        "OrderCancellation(bytes32 orderId,bytes32 quoteId,bytes32 deliveryHash,uint64 deliveredAt,uint8 status,uint256 released,uint256 providerPayment,uint64 expiry)"
    );
    ReleaseGateToken private token;
    CommerceKernel private kernel;
    address private payer;
    address private provider;
    address private vault;
    bytes32 private quote;
    uint64 private expiry;

    function setUp() public {
        payer = vm.addr(1);
        provider = vm.addr(2);
        token = new ReleaseGateToken();
        kernel = new CommerceKernel(token);
        vm.prank(provider);
        (uint256 businessId, address providerVault) =
            kernel.registerBusinessForSelf(keccak256("provider"));
        vault = providerVault;
        expiry = uint64(block.timestamp + 300);
        vm.prank(provider);
        quote = kernel.createQuoteV2(businessId, payer, keccak256("service"), keccak256("input"),
            100, 25, MILESTONE_RECIPIENT, expiry, 100, keccak256("salt"));
        token.mint(payer, 100);
        vm.prank(payer);
        token.approve(address(kernel), 100);
        vm.prank(payer);
        kernel.fundOrder(quote, ORDER);
    }

    function testSplitAfterMilestoneKeepsPriorPaymentAndPreventsReplay() public {
        vm.prank(provider);
        kernel.submitDelivery(ORDER, DELIVERY);
        vm.prank(payer);
        kernel.acceptMilestone(ORDER);
        bytes32 digest = _digest(20, DELIVERY, uint64(block.timestamp), 3, 25);
        bytes memory payerSignature = _sign(1, digest);
        bytes memory providerSignature = _sign(2, digest);
        kernel.cancelMutual(ORDER, 20, expiry, payerSignature, providerSignature);
        require(token.balanceOf(vault) == 20 && token.balanceOf(payer) == 55);
        require(token.balanceOf(MILESTONE_RECIPIENT) == 25);
        require(kernel.totalEscrow() == 0 && token.balanceOf(address(kernel)) == 0);
        require(kernel.orderStatus(ORDER) == CommerceKernel.OrderStatus.Refunded);
        vm.expectRevert(CommerceKernel.InvalidState.selector);
        kernel.cancelMutual(ORDER, 20, expiry, payerSignature, providerSignature);
    }

    function testFullRefund() public {
        bytes32 digest = _digest(0, 0, 0, 1, 0);
        kernel.cancelMutual(ORDER, 0, expiry, _sign(1, digest), _sign(2, digest));
        require(token.balanceOf(payer) == 100 && token.balanceOf(vault) == 0);
        require(kernel.totalEscrow() == 0);
    }

    function testFullProviderPayment() public {
        bytes32 digest = _digest(100, 0, 0, 1, 0);
        kernel.cancelMutual(ORDER, 100, expiry, _sign(1, digest), _sign(2, digest));
        require(token.balanceOf(vault) == 100 && token.balanceOf(payer) == 0);
        require(kernel.orderStatus(ORDER) == CommerceKernel.OrderStatus.Completed);
        require(kernel.totalEscrow() == 0);
    }

    function testRejectWrongSignerChangedAmountStaleStateAndExpiredConsent() public {
        bytes32 digest = _digest(30, 0, 0, 1, 0);
        bytes memory payerSignature = _sign(1, digest);
        bytes memory providerSignature = _sign(2, digest);
        bytes memory unrelatedSignature = _sign(3, digest);
        vm.expectRevert(CommerceKernel.Unauthorized.selector);
        kernel.cancelMutual(ORDER, 30, expiry, payerSignature, unrelatedSignature);
        vm.expectRevert(CommerceKernel.Unauthorized.selector);
        kernel.cancelMutual(ORDER, 31, expiry, payerSignature, providerSignature);
        vm.expectRevert(CommerceKernel.InvalidTerms.selector);
        kernel.cancelMutual(ORDER, 101, expiry, payerSignature, providerSignature);
        vm.prank(provider);
        kernel.submitDelivery(ORDER, DELIVERY);
        vm.expectRevert(CommerceKernel.Unauthorized.selector);
        kernel.cancelMutual(ORDER, 30, expiry, payerSignature, providerSignature);
        bytes32 newDigest = _digest(30, DELIVERY, uint64(block.timestamp), 2, 0);
        payerSignature = _sign(1, newDigest);
        providerSignature = _sign(2, newDigest);
        vm.warp(expiry);
        vm.expectRevert(CommerceKernel.Expired.selector);
        kernel.cancelMutual(ORDER, 30, expiry, payerSignature, providerSignature);
        require(kernel.totalEscrow() == 100);
    }

    function _digest(uint256 payment, bytes32 delivery, uint64 deliveredAt, uint8 status, uint256 released)
        private view returns (bytes32)
    {
        bytes32 structHash = keccak256(
            abi.encode(TYPEHASH, ORDER, quote, delivery, deliveredAt, status, released, payment, expiry)
        );
        return keccak256(abi.encodePacked("\x19\x01", kernel.domainSeparator(), structHash));
    }

    function _sign(uint256 key, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }
}
