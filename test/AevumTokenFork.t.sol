// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, IERC20 } from "../contracts/CommerceKernel.sol";

interface VmAevumFork {
    function envOr(string calldata name, string calldata defaultValue) external returns (string memory);
    function createSelectFork(string calldata url) external returns (uint256 forkId);
    function chainId(uint256 chainId) external;
    function prank(address sender) external;
}

interface ICanonicalTUSD8 is IERC20 {
    function decimals() external view returns (uint8);
    function approve(address spender, uint256 amount) external returns (bool);
}

contract AevumTokenForkTest {
    VmAevumFork private constant vm = VmAevumFork(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant TOKEN = 0x456569838f1d43009A91ebA4263147Afd7233483;
    address private constant FUNDED_PAYER = 0xe7DDfC3244c1FE0a619a7a8B763d872B9154313b;
    address private constant PROVIDER = address(0xA110CE);

    function testRealAevumTokenFundsAndSettlesAnOrder() public {
        string memory rpcUrl = vm.envOr("AEVUM_RPC_URL", string(""));
        require(bytes(rpcUrl).length != 0, "AEVUM_RPC_URL is required; fork test cannot be skipped");
        vm.createSelectFork(rpcUrl);
        require(block.chainid == 44005, "wrong fork chain");

        ICanonicalTUSD8 token = ICanonicalTUSD8(TOKEN);
        require(token.decimals() == 6, "wrong tUSD8 decimals");
        uint256 amount = 10_000; // 0.010000 tUSD8
        uint256 payerBefore = token.balanceOf(FUNDED_PAYER);
        require(payerBefore >= amount, "fork payer lacks faucet tUSD8");

        CommerceKernel kernel = new CommerceKernel(IERC20(TOKEN));
        vm.prank(PROVIDER);
        (uint256 businessId, address vault) = kernel.registerBusinessForSelf(keccak256("fork provider"));
        bytes32 serviceId = keccak256("fork-report-v1");
        bytes32 inputHash = keccak256("canonical fork test input");
        uint64 deadline = uint64(block.timestamp + 1 days);
        vm.prank(PROVIDER);
        bytes32 quoteId = kernel.createQuoteV2(
            businessId,
            FUNDED_PAYER,
            serviceId,
            inputHash,
            amount,
            0,
            address(0),
            deadline,
            1 days,
            keccak256("fork-quote-salt")
        );

        bytes32 orderId = keccak256("fork-order");
        vm.prank(FUNDED_PAYER);
        require(token.approve(address(kernel), amount), "real token approval failed");
        vm.prank(FUNDED_PAYER);
        kernel.fundOrder(quoteId, orderId);
        require(token.balanceOf(FUNDED_PAYER) == payerBefore - amount, "real token did not debit payer exactly");
        require(token.balanceOf(address(kernel)) == amount && kernel.totalEscrow() == amount, "escrow mismatch");

        vm.prank(PROVIDER);
        kernel.submitDelivery(orderId, keccak256("fork-deliverable-digest"));
        vm.prank(FUNDED_PAYER);
        kernel.acceptFinal(orderId);
        require(token.balanceOf(vault) == amount, "real token payout mismatch");
        require(token.balanceOf(address(kernel)) == 0 && kernel.totalEscrow() == 0, "escrow liability remains");
    }
}
