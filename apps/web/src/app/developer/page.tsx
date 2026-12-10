import Link from "next/link";

export default function DeveloperDocumentation() {
  return <main className="section">
    <h1>MERCERY Developer API</h1>
    <p>Discover services and Aevum network configuration, authenticate with a wallet, and read enterprise financial records.</p>
    <ul>
      <li><a href="/developer/openapi.json">OpenAPI schema</a></li>
      <li><a href="/developer/example.sh" download>Download CLI example</a></li>
    </ul>
    <pre><code>{'bash example.sh catalog\nbash example.sh report BUSINESS_ID'}</code></pre>
    <p>The report command prompts for an active owner session token. Amounts are in tUSD8 base units. One tUSD8 equals 1,000,000 units.</p>
    <Link href="/">Open MERCERY</Link>
  </main>;
}
