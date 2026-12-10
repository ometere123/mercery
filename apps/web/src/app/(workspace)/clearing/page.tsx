import type { Metadata } from "next";
import { WorkspaceApp } from "../../workspace-app";

export const metadata: Metadata = { title: "Clearing — Mercery", description: "Review consented multilateral settlement and liquidity-constrained clearing on Aevum." };

export default function ClearingPage() { return <WorkspaceApp initialWorkspace="Clearing" />; }
