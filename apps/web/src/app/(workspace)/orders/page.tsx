import type { Metadata } from "next";
import { WorkspaceApp } from "../../workspace-app";

export const metadata: Metadata = { title: "Orders — Mercery", description: "Fund, recover, deliver, accept, refund, and settle Mercery commercial orders." };

export default function OrdersPage() { return <WorkspaceApp initialWorkspace="Orders" />; }
