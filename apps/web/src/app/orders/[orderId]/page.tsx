import type { Metadata } from "next";
import Link from "next/link";

type Props = { params: Promise<{ orderId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { orderId } = await params;
  return { title: `Order ${orderId} — Mercery`, description: "Inspect a Mercery order, its recoverable intent, deliverable, and canonical financial state." };
}

export default async function OrderDetailPage({ params }: Props) {
  const { orderId } = await params;
  return <div className="app"><header className="bar"><div className="barInner"><Link className="logo" href="/" aria-label="Mercery home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">Mercery</span></Link><span className="barSpacer" /><Link className="action outline" href="/orders">Orders workspace</Link></div></header><main className="page detailPage"><div className="eyebrow">Order detail · recoverable route</div><h1>Order <em>{orderId}</em></h1><p className="pageIntro">This deep link preserves the order identity across refreshes and route transitions. Open the orders workspace to authenticate and load its live state, deliverables, and recovery controls.</p><div className="card detailCallout"><span className="statusBadge">Awaiting live session</span><p>Order state is never inferred from the URL alone. Mercery resolves it from the authenticated API and canonical Aevum receipts.</p><Link className="action" href="/orders">Open order controls <span aria-hidden>→</span></Link></div></main></div>;
}
