import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Customer portal & order lookup | LaunchPulse",
  description:
    "Look up a LaunchPulse order with your checkout email or Magic Token and open the matching workspace.",
  alternates: { canonical: "/portal" },
  robots: { index: false, follow: false },
  openGraph: {
    title: "Customer portal | LaunchPulse",
    description: "Passwordless LaunchPulse order lookup for paid customers.",
    url: "/portal",
  },
};

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return children;
}
