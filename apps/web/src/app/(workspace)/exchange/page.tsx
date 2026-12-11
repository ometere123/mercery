import type { Metadata } from "next";
import { WorkspaceApp } from "../../workspace-app";

export const metadata: Metadata = { title: "Exchange | Mercery", description: "Discover verified services and prepare wallet-authorized commercial orders on Aevum." };

export default function ExchangePage() { return <WorkspaceApp initialWorkspace="Exchange" />; }
