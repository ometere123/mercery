// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { CommerceKernel, IERC20 } from "../contracts/CommerceKernel.sol";

interface Vm {
    function envAddress(string calldata name) external returns (address);
    function envUint(string calldata name) external returns (uint256);
    function getCode(string calldata artifactPath) external returns (bytes memory);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

contract Deploy {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (CommerceKernel kernel, uint256 a, uint256 b, uint256 c) {
        address token = vm.envAddress("TOKEN_ADDRESS");
        address ownerA = vm.envAddress("BUSINESS_A_OWNER");
        address ownerB = vm.envAddress("BUSINESS_B_OWNER");
        address ownerC = vm.envAddress("BUSINESS_C_OWNER");
        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        bytes memory creationCode = abi.encodePacked(
            vm.getCode("CommerceKernel.sol:CommerceKernel"), abi.encode(IERC20(token))
        );
        address deployed;
        assembly ("memory-safe") {
            deployed := create(0, add(creationCode, 0x20), mload(creationCode))
        }
        require(deployed != address(0), "kernel deployment failed");
        kernel = CommerceKernel(deployed);
        (a,) = kernel.registerBusiness(ownerA, keccak256("analytics-enterprise"));
        (b,) = kernel.registerBusiness(ownerB, keccak256("data-preparation-enterprise"));
        (c,) = kernel.registerBusiness(ownerC, keccak256("assurance-enterprise"));
        vm.stopBroadcast();
    }
}

