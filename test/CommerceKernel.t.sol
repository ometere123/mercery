// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, EnterpriseVault, IERC20 } from "../contracts/CommerceKernel.sol";

interface Vm {
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function warp(uint256 timestamp) external;
    function expectRevert() external;
}

contract MockUSD8 {
    string public name = "tUSD8";
    string public symbol = "tUSD8";
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount);
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount && allowance[from][msg.sender] >= amount);
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract CommerceKernelTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    MockUSD8 internal token;
    CommerceKernel internal kernel;
    address internal a = address(0xA1);
    address internal b = address(0xB1);
    address internal c = address(0xC1);
    address internal customer = address(0xD1);
    uint256 internal aId;
    uint256 internal bId;
    uint256 internal cId;

    function setUp() public {
        token = new MockUSD8();
        kernel = new CommerceKernel(IERC20(address(token)));
        (aId,) = kernel.registerBusiness(a, keccak256("a"));
        (bId,) = kernel.registerBusiness(b, keccak256("b"));
        (cId,) = kernel.registerBusiness(c, keccak256("c"));
        vm.prank(a);
        kernel.setPolicy(aId, 1000, 0);
        vm.prank(b);
        kernel.setPolicy(bId, 1000, 0);
        vm.prank(c);
        kernel.setPolicy(cId, 1000, 0);
        token.mint(a, 300);
        token.mint(customer, 1200);
        vm.startPrank(a);
        token.approve(address(kernel), 0);
        vm.stopPrank();
    }

    function testOrderEscrowMilestoneAndFinal() public {
        uint64 deadline = uint64(block.timestamp + 1000);
        uint64 acceptanceEnd = deadline + 1000;
        bytes32 quote;
        vm.prank(a);
        quote = kernel.createQuote(
            aId,
            customer,
            keccak256("report"),
            keccak256("input"),
            120,
            20,
            deadline,
            acceptanceEnd,
            keccak256("q")
        );
        bytes32 orderId = keccak256("order");
        vm.startPrank(customer);
        token.approve(address(kernel), 120);
        kernel.fundOrder(quote, orderId);
        vm.stopPrank();
        vm.prank(a);
        kernel.submitDelivery(orderId, keccak256("artifact"));
        vm.prank(customer);
        kernel.acceptMilestone(orderId);
        vm.prank(customer);
        kernel.acceptFinal(orderId);
        require(token.balanceOf(address(kernel)) == 0, "escrow remains");
        require(token.balanceOf(kernel.vaultOf(aId)) == 120, "provider payout");
    }

    function testTimeoutRefundDoesNotPayTwice() public {
        uint64 deadline = uint64(block.timestamp + 10);
        uint64 acceptanceEnd = deadline + 10;
        bytes32 quote;
        vm.prank(a);
        quote = kernel.createQuote(
            aId,
            customer,
            keccak256("report"),
            keccak256("input"),
            120,
            20,
            deadline,
            acceptanceEnd,
            keccak256("q2")
        );
        vm.startPrank(customer);
        token.approve(address(kernel), 120);
        kernel.fundOrder(quote, keccak256("timeout"));
        vm.warp(block.timestamp + 11);
        kernel.claimExpired(keccak256("timeout"));
        vm.expectRevert();
        kernel.claimExpired(keccak256("timeout"));
        vm.stopPrank();
    }

    function testClearingUsesResidualLiquidity() public {
        bytes32 one = keccak256("one");
        bytes32 two = keccak256("two");
        bytes32 three = keccak256("three");
        vm.startPrank(a);
        token.approve(kernel.vaultOf(aId), 300);
        EnterpriseVault(kernel.vaultOf(aId)).deposit(300);
        kernel.commitPurchase(
            one, aId, bId, 45, uint64(block.timestamp + 1000), keccak256("n"), keccak256("i1")
        );
        vm.stopPrank();
        vm.prank(b);
        kernel.acceptPurchase(one);
        vm.startPrank(b);
        kernel.commitPurchase(
            two, bId, cId, 25, uint64(block.timestamp + 1000), keccak256("v"), keccak256("i2")
        );
        vm.stopPrank();
        vm.prank(c);
        kernel.acceptPurchase(two);
        vm.startPrank(c);
        kernel.commitPurchase(
            three, cId, aId, 15, uint64(block.timestamp + 1000), keccak256("b"), keccak256("i3")
        );
        vm.stopPrank();
        vm.prank(a);
        kernel.acceptPurchase(three);
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = one;
        ids[1] = three;
        ids[2] = two;
        // Intentionally unsorted input is rejected; the caller then uses canonical order.
        vm.prank(a);
        vm.expectRevert();
        kernel.approveBatch(ids, uint64(block.timestamp + 1000), keccak256("batch"));
        ids[0] = one;
        ids[1] = two;
        ids[2] = three;
        uint64 expiry = uint64(block.timestamp + 1000);
        bytes32 salt = keccak256("batch2");
        vm.prank(a);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(b);
        kernel.approveBatch(ids, expiry, salt);
        vm.prank(c);
        kernel.approveBatch(ids, expiry, salt);
        kernel.executeBatch(ids, expiry, salt);
        require(token.balanceOf(kernel.vaultOf(bId)) == 20, "b residual");
        require(token.balanceOf(kernel.vaultOf(cId)) == 10, "c residual");
    }

    function testOperatorCapsAndRevocation() public {
        address operator = address(0xE1);
        vm.prank(a);
        kernel.grantOperator(aId, operator, 10, 10, uint64(block.timestamp + 1000));
        vm.prank(operator);
        vm.expectRevert();
        kernel.commitPurchase(
            keccak256("over"),
            aId,
            bId,
            11,
            uint64(block.timestamp + 1000),
            keccak256("s"),
            keccak256("i")
        );
        vm.prank(a);
        kernel.revokeOperator(aId);
        vm.prank(operator);
        vm.expectRevert();
        kernel.commitPurchase(
            keccak256("revoked"),
            aId,
            bId,
            1,
            uint64(block.timestamp + 1000),
            keccak256("s"),
            keccak256("i")
        );
    }
}

