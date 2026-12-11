import type { Metadata } from "next";
import Link from "next/link";

type Props = { params: Promise<{ serviceId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { serviceId } = await params;
  return { title: `${serviceId} | Mercery Exchange`, description: "Inspect a versioned Mercery service before requesting a wallet-bound quote." };
}

export default async function ServiceDetailPage({ params }: Props) {
  const { serviceId } = await params;
  return <div className="app"><header className="bar"><div className="barInner"><Link className="logo" href="/" aria-label="Mercery home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">Mercery</span></Link><span className="barSpacer" /><Link className="action outline" href="/exchange">Exchange workspace</Link></div></header><main className="page detailPage"><div className="eyebrow">Service detail · versioned catalog</div><h1>Prepare <em>{serviceId}</em></h1><p className="pageIntro">Service terms, provider identity, quote signatures, and delivery requirements are resolved from the live registry. Start in the exchange workspace to request a current quote.</p><div className="card detailCallout"><span className="statusBadge good">Aevum commercial service</span><p>Quotes bind the selected service, exact input digest, customer wallet, price, delivery deadline, and authorized recipient.</p><Link className="action" href="/exchange">Request a quote <span aria-hidden>→</span></Link></div></main></div>;
}
