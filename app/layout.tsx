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
    description: "水洗黑板清潔機器人的單頁操作台，模擬定位、清潔進度、剩餘水量與急停。",
    icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
    openGraph: {
      title: "水洗黑板清潔機器人｜HMI 控制中心",
      description: "模擬黑板定位、全板清潔和急停操作。",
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
