import type { Metadata } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { I18nProvider } from "@/components/I18nProvider";
import { ThemeProvider } from "@/components/ThemeProvider";
import AmbientFrostStage from "@/components/frosted/AmbientFrostStage";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-jakarta",
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://pulse.statementflow.win"),
  title: "LaunchPulse — Directory Distribution, Buyer Radar & Channel Attribution",
  description:
    "Post-launch workspace for SaaS founders: pace 100+ directory submissions, watch buyer-intent threads, tag channel URLs, and attribute /r/ shortlink clicks to a verifiable report.",
  robots: { index: true, follow: true },
  openGraph: {
    title: "LaunchPulse — Directory Distribution, Buyer Radar & Channel Attribution",
    description:
      "Pace 100+ curated directories, capture buyer-intent threads, and attribute tagged channel links plus /r/ shortlinks to a public growth report.",
    url: "https://pulse.statementflow.win",
    siteName: "LaunchPulse",
    images: [
      {
        url: "/og-launchpulse-v8.png",
        width: 2880,
        height: 1840,
        alt: "LaunchPulse V8 — SaaS Distribution & Revenue Attribution Workspace",
      },
    ],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "LaunchPulse — Directory Distribution, Buyer Radar & Channel Attribution",
    description:
      "100+ curated SaaS directories paced across 3 waves, live HTTP 200 + dofollow verification, buyer radar, and tracked channel shortlinks.",
    images: ["/og-launchpulse-v8.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="launchpulse"
      suppressHydrationWarning
      className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/npm/misans@4.0.0/lib/Normal/MiSans-Regular.min.css"
        />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/npm/misans@4.0.0/lib/Normal/MiSans-Medium.min.css"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "LaunchPulse",
              applicationCategory: "BusinessApplication",
              operatingSystem: "Web",
              url: "https://pulse.statementflow.win",
              description:
                "100+ curated SaaS directory distribution, buyer-intent radar, tagged channel links, and Cloudflare Edge revenue attribution.",
              offers: {
                "@type": "AggregateOffer",
                lowPrice: "29",
                highPrice: "299",
                priceCurrency: "USD",
                offerCount: "3",
              },
            }),
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var s=localStorage.getItem('lp_locale');var n=(navigator.language||'').toLowerCase();var l=(s==='en'||s==='zh'||s==='ja')?s:(n.indexOf('zh')===0?'zh':n.indexOf('ja')===0?'ja':'en');document.documentElement.lang=l;}catch(e){}})();`,
          }}
        />
        <script src="/api/pixel.js" defer />
      </head>
      <body className="bg-background text-foreground antialiased relative min-h-screen">
        <ThemeProvider>
          <AmbientFrostStage />
          <div className="relative z-10 flex min-h-screen flex-col">
            <I18nProvider>{children}</I18nProvider>
          </div>
        </ThemeProvider>
      </body>
    </html>
  );
}
