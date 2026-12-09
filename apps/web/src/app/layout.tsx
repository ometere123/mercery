import "./globals.css";

export const metadata = { title: "MERCERY — autonomous commercial network", description: "Aevum-native service commerce with recoverable payments and consented clearing." };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
