import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign in or create a workspace | LaunchPulse",
  description:
    "Create a LaunchPulse workspace or sign in to replace the sample sandbox with your product URL, directory pacing, buyer radar, and tracked shortlinks.",
  alternates: { canonical: "/login" },
  robots: { index: false, follow: false },
  openGraph: {
    title: "Sign in | LaunchPulse",
    description: "Sign in to your LaunchPulse growth workspace.",
    url: "/login",
  },
};

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
