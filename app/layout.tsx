import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("host") ?? "localhost:5173";
  const protocol = requestHeaders.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const imageUrl = `${protocol}://${host}/og.png`;

  return {
    title: "水洗黑板清潔機器人｜HMI 控制中心",
    description: "水洗黑板清潔機器人的即時監控、手動遙控、自動清潔與安全警報介面。",
    icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
    openGraph: {
      title: "水洗黑板清潔機器人｜HMI 控制中心",
      description: "即時監控機器人位置、電量、水量，並切換自動清潔與手動遙控模式。",
      images: [{ url: imageUrl, width: 1672, height: 936, alt: "水洗黑板清潔機器人 HMI 控制中心" }],
      type: "website",
    },
    twitter: { card: "summary_large_image", images: [imageUrl] },
  };
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
